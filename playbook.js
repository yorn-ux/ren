// playbook-v4: Yorn's day-trading playbook (knowledge/liquidity-sweeps.md). No AI decides anything.
//   4h  bias: HH/HL buys only, LH/LL sells only, ranging no trade
//   1h  break of structure with a strong candle, leaving a fresh zone and order block
//   15m price returns to the zone, a CHoCH closes, entry on the retrace into FVG / order block / iFVG / zone
// A+ = liquidity sweep and at least 3 of 4 extras. B = a sweep with fewer extras, or no sweep but a 1h FVG.
// NOT backtested. Compare with the old engine (strategies.js) before trusting it.
const { getCandles, calcATR } = require('./indicators');
const { resolve, costsFor } = require('./strategyConfig');
const { blockedByClock, findSwings, findBOS, findTrendline, findZones, h4Context, findOB, findFVG, distinctZones, zoneState } = require('./strategies');

const RULES = {
  swing15: 2,        // candles each side of a 15m swing
  swing1h: 2,
  swingSweep15: 3,   // a 15m level must be a clearer swing to count as liquidity
  recentH1: 72,      // how far back (1h candles) a break and its zone are still considered
  sweepBeforeBos: 12, // 1h candles before the break in which the sweep must happen
  chochRecent: 8,    // the 15m CHoCH must be within the last N closed 15m candles
  extrasForAPlus: 3,
  // Looser options, off by default. backtest/variants.js measures what each one changes.
  bias1h: true,                // when the 4h trend is unclear, follow the 1h trend (B at most)
  zones1h: true,               // any 1h supply/demand zone can be traded, not only the zone of a break of structure
  failedZones: true,           // a 1h zone that price closes through flips: failed demand sells, failed supply buys
  counterTrendFlips: false,    // true: failed zones may also be traded against the 4h trend
  zoneVisits: 2,               // returns to a zone allowed, counting the current one
  targetCharts: ['1h', '4h'],  // where target liquidity is read from
  simple: false,               // true: take profit is a fixed 2R; nothing is rejected for liquidity in the way
  biasFromBos: false,          // true: when 4h HH/HL is unclear, follow the last 4h break of structure
};

// Rejection reasons in the order the checks run.
const STAGES = ['zone_failed', 'not_fresh', 'not_retraced', 'zone_failed_15m', 'no_choch', 'choch_old', 'stop_not_valid', 'stop_too_wide', 'price_ran_away', 'no_target', 'rr_too_low', 'net_rr_too_low', 'no_sweep_no_fvg'];

const trim = c => c.slice(0, -1);
const fmt = v => v.toFixed(v > 100 ? 2 : 5);
const body = c => Math.abs(c.close - c.open);
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const overlaps = (c, z) => c.low <= z.high && c.high >= z.low;

// Trading hours, in the market's own time zone so summer time is handled.
// Gold and EURUSD: 8:00-17:00 London. Nasdaq: 9:30-14:00 New York.
function outsideHours(symbol, now) {
  const nasdaq = /US100|NASDAQ/i.test(symbol);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: nasdaq ? 'America/New_York' : 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(p => [p.type, p.value]));
  const m = Number(parts.hour) * 60 + Number(parts.minute);
  const ok = nasdaq ? m >= 570 && m < 840 : m >= 480 && m < 1020;
  return ok ? null : `Outside my trading hours for this market (${nasdaq ? '9:30am to 2pm New York' : '8am to 5pm London'}).`;
}

function previousDay(candles, direction) {
  const time = c => c.time ?? c.t;
  if (time(candles.at(-1)) === undefined) return null;
  const day = c => Math.floor(time(c) / 86400);
  const earlier = candles.filter(c => day(c) < day(candles.at(-1)));
  if (!earlier.length) return null;
  const list = earlier.filter(c => day(c) === day(earlier.at(-1)));
  return direction === 'BUY' ? Math.min(...list.map(c => c.low)) : Math.max(...list.map(c => c.high));
}

// A wick beyond an earlier swing (or yesterday's high/low) that closes back, AND starts the move:
// nothing up to holdUntil may go beyond the sweep's wick.
// levelBefore: only swings formed before that index count (on 15m: levels that existed before this visit).
function findSweep(candles, from, to, direction, atr, n, holdUntil, levelBefore = Infinity) {
  const buy = direction === 'BUY';
  const sw = findSwings(candles, n);
  const list = buy ? sw.lows : sw.highs;
  for (let j = to; j >= Math.max(0, from); j--) {
    const c = candles[j];
    if (candles.slice(j + 1, holdUntil + 1).some(x => (buy ? x.low < c.low : x.high > c.high))) continue;
    const taken = price => (buy ? c.low < price && c.close > price : c.high > price && c.close < price);
    const levels = list.filter(s => s.index + n < j && s.index < levelBefore && taken(s.price))
      .map(s => ({ price: s.price, major: list.some(o => o !== s && Math.abs(o.price - s.price) <= atr * 0.15) }));
    const pd = previousDay(candles.slice(0, j + 1), direction);
    if (pd !== null && taken(pd)) levels.push({ price: pd, major: true });
    if (levels.length) return { index: j, extreme: buy ? c.low : c.high, ...(levels.find(l => l.major) || levels[0]) };
  }
  return null;
}

// Every recent 1h break of structure with a strong candle, its order block and zone, newest first.
function findSetups(closed1, direction, cfg) {
  const buy = direction === 'BUY', n = RULES.swing1h;
  const sw = findSwings(closed1, n);
  const list = buy ? sw.highs : sw.lows;
  const last = closed1.length - 1;
  const beyond = (c, p) => (buy ? c.close > p : c.close < p);
  const out = [];
  for (let k = last; k >= Math.max(30, last - RULES.recentH1); k--) {
    const level = list.filter(s => s.index + n < k).at(-1);
    if (!level || !beyond(closed1[k], level.price) || closed1.slice(level.index + 1, k).some(c => beyond(c, level.price))) continue;
    let impulse = -1;
    for (let i = k; i >= k - 4 && i > level.index; i--) {
      const c = closed1[i];
      const typical = median(closed1.slice(Math.max(0, i - 20), i).map(body));
      if ((buy ? c.close > c.open : c.close < c.open) && body(c) >= typical * cfg.displacementBody) { impulse = i; break; }
    }
    if (impulse < 0) continue;
    const ob = findOB(closed1, impulse, direction);
    if (!ob) continue;
    const base = closed1.slice(ob.index, impulse);
    const zone = buy ? { low: Math.min(...base.map(c => c.low)), high: ob.high } : { low: ob.low, high: Math.max(...base.map(c => c.high)) };
    out.push({ source: 'bos', k, impulse, level: level.price, ob, zone, fvg: findFVG(closed1, impulse, direction) });
  }
  return out;
}

// 1h supply/demand zones: the ones still holding, and the failed ones, which now work the other way.
function zoneSetups(closed1, direction) {
  const buy = direction === 'BUY', out = [];
  const from = Math.max(0, closed1.length - 1 - RULES.recentH1);
  for (const z of distinctZones(findZones(closed1))) {
    const demand = z.type === 'demand';
    const state = zoneState(closed1, z, 4);
    if (!state || state.direction !== direction) continue;
    if (state.failed ? !RULES.failedZones : !RULES.zones1h) continue;
    const k = state.failed ? closed1.findIndex((c, i) => i > z.formed && (demand ? c.close < z.low : c.close > z.high)) : z.formed;
    if (k < from) continue;
    const gap = gaps(closed1, k - (state.failed ? 2 : 5), k + (state.failed ? 1 : 0), direction).at(-1) || null;
    out.push({ source: state.failed ? 'flip' : 'zone', k, level: buy ? z.high : z.low, zone: { low: z.low, high: z.high }, fvg: gap });
  }
  return out;
}

// Three-candle gaps in [from, to]. kind 'BUY' is a bullish gap, 'SELL' a bearish one.
function gaps(c, from, to, kind) {
  const out = [];
  for (let m = Math.max(1, from); m <= Math.min(to, c.length - 2); m++) {
    if (kind === 'BUY' && c[m + 1].low > c[m - 1].high) out.push({ low: c[m - 1].high, high: c[m + 1].low, at: m + 1 });
    if (kind === 'SELL' && c[m + 1].high < c[m - 1].low) out.push({ low: c[m + 1].high, high: c[m - 1].low, at: m + 1 });
  }
  return out;
}

// Where to enter after the CHoCH. Areas in the same place are treated as one: the entry is the first touch of their overlap.
function entryArea(c, { tap, turn, choch, zone, direction }) {
  const buy = direction === 'BUY';
  const areas = gaps(c, turn, choch, direction).map(g => ({ ...g, kind: 'FVG' }));
  for (const g of gaps(c, tap - 20, turn, buy ? 'SELL' : 'BUY')) {
    const through = c.slice(Math.max(g.at + 1, turn), choch + 1).some(x => (buy ? x.close > g.high : x.close < g.low));
    if (through) areas.push({ ...g, kind: 'iFVG' });
  }
  const ob = findOB(c, turn + 2, direction);
  if (ob) areas.push({ low: ob.low, high: ob.high, kind: 'order block' });
  const price = c[choch].close;
  // Only areas behind price and touching the 1h zone or beyond it in the trade's favour.
  const usable = areas.filter(a => (buy ? a.high <= price && a.high >= zone.low : a.low >= price && a.low <= zone.high));
  if (!usable.length) return { low: zone.low, high: zone.high, kinds: [buy ? 'demand zone' : 'supply zone'] };
  const first = usable.reduce((best, a) => ((buy ? a.high > best.high : a.low < best.low) ? a : best));
  let { low, high } = first;
  const kinds = new Set([first.kind]);
  for (const a of [...usable, { ...zone, kind: buy ? 'demand zone' : 'supply zone' }]) {
    if (a.low <= high && a.high >= low) { low = Math.max(low, a.low); high = Math.min(high, a.high); kinds.add(a.kind); }
  }
  return { low, high, kinds: [...kinds] };
}

function analyze({ h4, h1, m15 }, name = 'Market', now = new Date(), opts = {}) {
  const cfg = resolve(opts.config);
  const symbol = opts.symbol || name;
  const closed4 = trim(h4), closed1 = trim(h1), closed15 = trim(m15);
  const price = m15.at(-1).close;
  const atr15 = calcATR(closed15, 14), atr1 = calcATR(closed1, 14);
  const checks = { bias: false, zone: false, sweep: false, confirm: false, rr: false };
  const diag = { momentum: {}, candidates: {}, events: [] };
  const none = (why, reason, direction = null) => {
    if (reason) diag.candidates[`v4:${reason}`] = 1;
    return { hasSetup: false, price, checks, direction, diag, message: `No setup on ${name}. ${why}` };
  };
  if (closed15.length < 60 || closed1.length < 40 || closed4.length < 30 || !atr15 || !atr1) return none('Not enough price history yet.');
  if (!opts.ignoreClock) {
    const blocked = blockedByClock(now) || outsideHours(symbol, now);
    if (blocked) return none(blocked);
  }

  const ctx = h4Context(closed4, price);
  if (ctx && ctx.structure === 'ranging' && RULES.biasFromBos) {
    const last = findBOS(closed4, findSwings(closed4, cfg.swingHtf), cfg.swingHtf, cfg.htfBosRecent);
    if (last) ctx.structure = last.direction === 'BUY' ? 'bullish' : 'bearish';
  }
  let from1h = false;
  if (ctx && ctx.structure === 'ranging' && RULES.bias1h) {
    const lower = h4Context(closed1, price); // the same HH/HL reading, on the 1h chart
    if (lower && lower.structure !== 'ranging') { ctx.structure = lower.structure; from1h = true; }
  }
  if (!ctx || ctx.structure === 'ranging') return none('Neither the 4h nor the 1h trend is clear.', 'no_bias');
  checks.bias = true;
  const direction = ctx.structure === 'bullish' ? 'BUY' : 'SELL';
  const buy = direction === 'BUY', sign = buy ? 1 : -1;
  const no = (why, reason) => none(why, reason, direction);

  // Try each zone, newest first. If none qualifies, report the one that got furthest.
  const against = buy ? 'SELL' : 'BUY';
  const setups = [...findSetups(closed1, direction, cfg), ...zoneSetups(closed1, direction)].map(x => ({ ...x, direction }))
    .concat(RULES.counterTrendFlips ? zoneSetups(closed1, against).filter(x => x.source === 'flip').map(x => ({ ...x, direction: against })) : [])
    .sort((a, b) => b.k - a.k);
  if (!setups.length) return no('No recent 1h break of structure or supply/demand zone to trade.', 'no_bos');
  const attempt = s => {
    const direction = s.direction, buy = direction === 'BUY', sign = buy ? 1 : -1;
    const flip = s.source === 'flip';
    const what = flip ? `failed ${buy ? 'supply' : 'demand'} zone, flipped` : s.source === 'zone' ? `1h ${buy ? 'demand' : 'supply'} zone` : '1h break of structure';
    const local = { zone: false, sweep: false, confirm: false, rr: false };
    const fail = (why, reason) => ({ why, reason, local, depth: STAGES.indexOf(reason) });
  const { zone } = s;
  const after1 = closed1.slice(s.k + 1);
  const failed = c => (buy ? c.close < zone.low : c.close > zone.high);
  if (after1.some(failed)) return fail('The 1h zone has failed.', 'zone_failed');
  // Still usable: at most RULES.zoneVisits returns to the zone since the break, counting the current one.
  // Price still leaving the zone right after the break is not a test of it.
  let visits = 0, inside = true, lastIn = -1, leftAt = -1;
  for (let i = s.k + 1; i < closed1.length; i++) {
    if (overlaps(closed1[i], zone)) { if (!inside) { visits++; inside = true; } if (visits) lastIn = i; } else { inside = false; if (leftAt < 0) leftAt = i; }
  }
  if (visits > RULES.zoneVisits || (visits >= 1 && lastIn < closed1.length - 5)) return fail('The zone has already been tested.', 'not_fresh');
  local.zone = true;

  // The latest visit on 15m.
  const start = Math.max(20, closed15.length - ((closed1.length - 1 - leftAt) * 4 + 3));
  let tap = -1, inVisit = -1;
  for (let i = closed15.length - 1; i >= start; i--) {
    if (overlaps(closed15[i], zone)) { if (inVisit < 0) inVisit = i; tap = i; } else if (inVisit >= 0 && inVisit - i > 4) break;
  }
  if (tap < 0 || leftAt < 0) return fail('Waiting for price to return to the 1h zone.', 'not_retraced');
  if (closed15.slice(tap).some(failed)) return fail('A 15m candle closed beyond the zone.', 'zone_failed_15m');

  // CHoCH: from the deepest point of the visit, a close beyond the last 15m swing that led into it.
  const since = closed15.slice(tap);
  const turnPrice = buy ? Math.min(...since.map(c => c.low)) : Math.max(...since.map(c => c.high));
  const turn = tap + since.findIndex(c => (buy ? c.low : c.high) === turnPrice);
  const sw15 = findSwings(closed15, RULES.swing15);
  const pivot = (buy ? sw15.highs : sw15.lows).filter(x => x.index < turn).at(-1);
  const choch = pivot ? closed15.findIndex((c, i) => i > turn && (buy ? c.close > pivot.price : c.close < pivot.price)) : -1;
  if (choch < 0) return fail('Price is at the zone; waiting for a 15m CHoCH to close.', 'no_choch');
  if (closed15.length - 1 - choch >= RULES.chochRecent) return fail('The 15m CHoCH is old; I am not chasing it.', 'choch_old');
  local.confirm = true;

  // Liquidity: on 1h before the break, or on 15m at the zone.
  const sweep1 = findSweep(closed1, s.k - RULES.sweepBeforeBos, s.k, direction, atr1, RULES.swing1h, s.k);
  const sweep = sweep1 || findSweep(closed15, tap, choch, direction, atr15, RULES.swingSweep15, choch, tap);
  local.sweep = !!sweep;

  const area = entryArea(closed15, { tap, turn, choch, zone, direction });
  const entry = buy ? area.high : area.low;
  const far = buy ? Math.min(zone.low, turnPrice, sweep ? sweep.extreme : Infinity) : Math.max(zone.high, turnPrice, sweep ? sweep.extreme : -Infinity);
  const stopLoss = far - sign * atr1 * cfg.stopBufferAtr;
  const risk = sign * (entry - stopLoss);
  if (risk <= 0 || sign * (price - stopLoss) <= 0) return fail('The stop level is no longer valid.', 'stop_not_valid');
  if (risk > atr1 * cfg.maxRiskAtr1h) return fail('The stop would be too wide.', 'stop_too_wide');
  if (sign * (price - entry) >= risk) return fail('Price has moved too far from the entry.', 'price_ran_away');

  // Target: the nearest unbroken swing or opposing zone on 1h and 4h.
  const ahead = [];
  for (const [candles, tf] of [[closed1, '1h'], [closed4, '4h']].filter(x => RULES.targetCharts.includes(x[1]))) {
    const sw = findSwings(candles, cfg.swingHtf);
    for (const x of buy ? sw.highs : sw.lows) {
      if (!candles.slice(x.index + 1).some(c => (buy ? c.close > x.price : c.close < x.price))) ahead.push({ price: x.price, source: `${tf} swing ${buy ? 'high' : 'low'}` });
    }
    for (const z of distinctZones(findZones(candles))) {
      if (z.type !== (buy ? 'supply' : 'demand')) continue;
      const st = zoneState(candles, z, 4);
      if (st && !st.failed) ahead.push({ price: buy ? z.low : z.high, source: `${tf} ${z.type} zone` });
    }
  }
  const targets = ahead.filter(a => Number.isFinite(a.price) && sign * (a.price - entry) > 0);
  if (!targets.length && !RULES.simple) return fail('I cannot find a real target ahead.', 'no_target');
  const nearest = targets.length ? targets.reduce((b, a) => (Math.abs(a.price - entry) < Math.abs(b.price - entry) ? a : b)) : null;
  const room = nearest ? Math.abs(nearest.price - entry) / risk : Infinity;
  if (room < cfg.minRR && !RULES.simple) return fail('The next liquidity is closer than 1:2.', 'rr_too_low');
  const ratio = room >= 3 && !RULES.simple ? '1:3' : '1:2';
  const targetPoint = RULES.simple ? { price: entry + sign * risk * 2, source: 'fixed 2R' } : nearest;
  const costs = costsFor(cfg, symbol);
  const netRR = ((ratio === '1:3' ? 3 : 2) * risk - costs.roundTrip) / (risk + costs.roundTrip);
  if (netRR < cfg.minNetRR) return fail('After costs the reward is too small.', 'net_rr_too_low');
  local.rr = true;

  const extras = [
    ['Order block with an FVG', !!s.fvg],
    ['Swept major liquidity (equal highs/lows or yesterday)', !!(sweep && sweep.major)],
    [buy ? 'Buying in the lower half of the 4h range' : 'Selling in the upper half of the 4h range', buy ? ctx.location === 'discount' : ctx.location === 'premium'],
    ['Room for 1:3', room >= 3],
  ];
  if (!sweep && !s.fvg && !RULES.simple) return fail('No liquidity sweep, and the 1h break left no FVG, so it does not qualify as a B.', 'no_sweep_no_fvg');
  const grade = !from1h && sweep && extras.filter(x => x[1]).length >= RULES.extrasForAPlus ? 'A+' : 'B';
  const category = sweep ? 'continuation' : 'momentum';
  const trendline = !!findTrendline(closed1, findSwings(closed1, RULES.swing1h), direction);
  const sweepTag = buy ? 'liq_sweep_ssl' : 'liq_sweep_bsl';
  const missing = [!sweep && 'no liquidity sweep', ...extras.filter(x => !x[1]).map(x => `no extra: ${x[0]}`)].filter(Boolean);
  const target = n => entry + sign * risk * n;
  const kinds = area.kinds.join(' + ');

  return {
    hasSetup: true, price, checks: Object.assign(checks, local), direction, category, unproven: from1h || !sweep || direction !== (ctx.structure === 'bullish' ? 'BUY' : 'SELL'), grade, confidence: grade === 'A+' ? 80 : 55, missing, diag,
    checklist: [[from1h ? '1h bias (4h unclear)' : '4h bias', true], [what, true], ['First or second return to zone', true], ['15m CHoCH', true], ['At least 1:2', true], ['Liquidity swept', !!sweep], ...extras, ['Trendline (note only)', trendline]],
    score: null, scoreParts: null,
    entry, stopLoss, target1R: target(1), target2R: target(2), target3R: target(3), ratio,
    target: targetPoint, netRR: Math.round(netRR * 100) / 100, costs,
    zoneKind: 'respected', zoneType: buy ? 'demand' : 'supply', zoneTf: '1h', zoneHigh: zone.high, zoneLow: zone.low, fresh: true,
    liquidity: { price: sweep ? sweep.price : s.level, kind: sweep ? (sweep.major ? 'major liquidity' : buy ? 'swing low' : 'swing high') : 'no sweep', minutesAgo: (closed1.length - (sweep1 ? sweep1.index : s.k)) * 60 },
    confirmation: `15m CHoCH at ${fmt(pivot.price)}; entry at the ${kinds}`,
    biasText: `${from1h ? '4h unclear, 1h' : '4h'} ${ctx.structure} (${ctx.location} of the range ${fmt(ctx.rangeLow)} to ${fmt(ctx.rangeHigh)})`,
    bosLevel: s.level, zoneSource: s.source, setupText: what, entryKinds: area.kinds,
    tags: [from1h && 'bias_1h', sweep && 'h1_sweep', sweep && sweepTag, !sweep && 'no_sweep', 'displacement', s.source === 'bos' ? 'bos_h1' : flip ? 'sd_zone_failed' : 'sd_zone_fresh', 'ob', s.fvg && 'fvg', area.kinds.includes('iFVG') && 'ifvg', 'choch', trendline && 'trendline', category, grade === 'A+' && 'a_plus'].filter(Boolean),
    strategiesUsed: [from1h ? '1h trend' : '4h trend', what, 'Order block / supply-demand', s.fvg && 'Fair value gap', sweep && 'Liquidity sweep', '15m CHoCH', `Entry: ${kinds}`].filter(Boolean),
    invalidAt: buy ? zone.low : zone.high, obBoundary: buy ? zone.low : zone.high,
    opportunityId: `${direction}:${fmt(zone.high)}:${fmt(zone.low)}`,
    signals: { sweep: !!sweep, primary: category, others: [], conflicting: [] },
  };
  };
  let best = null;
  for (const s of setups) {
    const result = attempt(s);
    if (result.hasSetup) return result;
    if (!best || result.depth > best.depth) best = result;
  }
  Object.assign(checks, best.local);
  return no(best.why, best.reason);
}

async function evaluateStrategies(symbol, name = symbol) {
  const [h4, h1, m15] = await Promise.all([getCandles(symbol, '4h', 120), getCandles(symbol, '1h', 200), getCandles(symbol, '15m', 300)]);
  return analyze({ h4, h1, m15 }, name, new Date(), { symbol });
}

module.exports = { analyze, evaluateStrategies, outsideHours, findSweep, entryArea, RULES };
