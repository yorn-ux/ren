// playbook-v5: the Master Smart Money Concepts playbook. No AI decides anything.
//   D1/H4/H1  structure and liquidity        15m  liquidity sweep and reclaim
//   5m        CHOCH/BOS with displacement, then the FVG / order block it left
// Every setup is scored out of 100 and mandatory conditions cannot be outvoted by the score.
// Only closed candles are read; the forming candle supplies nothing but the current price.
const { getCandles, calcATR } = require('./indicators');
const { resolveSmc } = require('./smcConfig');
const { resolve: resolveCosts, costsFor } = require('./strategyConfig');
const { blockedByClock, findSwings, findOB } = require('./strategies');
const { tradingCandles } = require('./marketHours');

const SEC = { d1: 86400, h4: 14400, h1: 3600, m15: 900, m5: 300 };
const NEED = { d1: 20, h4: 30, h1: 60, m15: 80, m5: 100 };
const T = c => c.time ?? c.t;
const fmt = v => v.toFixed(v > 100 ? 2 : 5);
const body = c => Math.abs(c.close - c.open);
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// ---- clocks ------------------------------------------------------------------------------------
const formats = new Map(), clockCache = new Map();
function local(tz, sec) {
  const key = `${tz}|${sec}`;
  let v = clockCache.get(key);
  if (v) return v;
  if (!formats.has(tz)) formats.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  const p = Object.fromEntries(formats.get(tz).formatToParts(new Date(sec * 1000)).map(x => [x.type, x.value]));
  v = { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
  if (clockCache.size > 200000) clockCache.clear();
  clockCache.set(key, v);
  return v;
}
const minuteIn = (tz, sec) => local(tz, sec).minute;
const mins = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const within = (minute, from, to) => minute >= mins(from) && minute < mins(to);

function sessionName(cfg, sec) {
  for (const [name, label] of [['newYork', 'New York'], ['london', 'London'], ['asian', 'Asian']]) {
    const s = cfg.sessions[name];
    if (within(local(s.tz, sec).minute, s.from, s.to)) return label;
  }
  return 'Outside the main sessions';
}

const marketKey = symbol => (/US100|NASDAQ|USTEC|NAS100/i.test(symbol) ? 'US100' : 'XAU/USD');

function outsideWindow(cfg, symbol, sec) {
  const w = cfg.windows[marketKey(symbol)];
  return within(local(w.tz, sec).minute, w.from, w.to) ? null : `Outside my trading window for this market (${w.from} to ${w.to}, ${w.tz.split('/')[1].replace('_', ' ')} time).`;
}

// ---- structure and liquidity -------------------------------------------------------------------
// HH and HL is bullish, LH and LL bearish. Otherwise the last candle close through a swing decides.
function structureOf(c, n = 2, recent = 40) {
  const sw = findSwings(c, n);
  const [h2, h1] = sw.highs.slice(-2), [l2, l1] = sw.lows.slice(-2);
  if (h1 && l1) {
    if (h1.price > h2.price && l1.price > l2.price) return 'bullish';
    if (h1.price < h2.price && l1.price < l2.price) return 'bearish';
  }
  for (let i = c.length - 1; i >= Math.max(0, c.length - recent); i--) {
    const hi = sw.highs.filter(s => s.index + n < i).at(-1), lo = sw.lows.filter(s => s.index + n < i).at(-1);
    if (hi && c[i].close > hi.price && c[i - 1]?.close <= hi.price) return 'bullish';
    if (lo && c[i].close < lo.price && c[i - 1]?.close >= lo.price) return 'bearish';
  }
  return 'neutral';
}

// High and low of the latest finished run of one session.
function sessionRange(cfg, m15, name, nowSec) {
  const s = cfg.sessions[name];
  const today = local(s.tz, nowSec);
  let day = null, high = -Infinity, low = Infinity, end = 0;
  for (let i = m15.length - 1; i >= 0; i--) {
    const at = local(s.tz, T(m15[i]));
    if (!within(at.minute, s.from, s.to) || (at.day === today.day && today.minute < mins(s.to))) continue;
    if (day && at.day !== day) break;
    day = at.day;
    high = Math.max(high, m15[i].high); low = Math.min(low, m15[i].low);
    end = Math.max(end, T(m15[i]) + SEC.m15);
  }
  return day ? { high, low, since: end } : null;
}

// Levels where stops rest. side 'low' is sell-side liquidity, 'high' is buy-side.
function liquidityLevels(data, side, cfg, atr15, nowSec) {
  const { d1, h4, h1, m15 } = data;
  const low = side === 'low';
  const out = [];
  const add = (price, name, quality, since) => { if (Number.isFinite(price)) out.push({ price, name, quality, since }); };
  const word = low ? 'low' : 'high';

  const pd = d1.at(-1);
  if (pd) add(pd[word], `previous day ${word}`, 15, T(pd) + SEC.d1);
  const week = sec => Math.floor((sec / 86400 + 3) / 7);
  const lastWeek = d1.filter(c => week(T(c)) === week(nowSec) - 1);
  if (lastWeek.length) add((low ? Math.min : Math.max)(...lastWeek.map(c => c[word])), `previous week ${word}`, 15, T(lastWeek.at(-1)) + SEC.d1);
  for (const [key, label] of [['asian', 'Asian'], ['london', 'London'], ['newYork', 'New York']]) {
    const r = sessionRange(cfg, m15, key, nowSec);
    if (r) add(r[word], `${label} ${word}`, 14, r.since);
  }
  const swings = (c, sec, name, quality, keep) => {
    const list = findSwings(c, cfg.swing)[low ? 'lows' : 'highs'].slice(-keep);
    for (const s of list) add(s.price, name, quality, T(c[s.index]) + sec * (cfg.swing + 1));
    return list.map(s => ({ price: s.price, since: T(c[s.index]) + sec * (cfg.swing + 1) }));
  };
  swings(h4, SEC.h4, `4h swing ${word}`, 12, 8);
  swings(h1, SEC.h1, `1h swing ${word}`, 11, 10);
  const minor = swings(m15, SEC.m15, `15m swing ${word}`, 7, 12);
  for (let i = 1; i < minor.length; i++) {
    const twin = minor.slice(0, i).find(x => Math.abs(x.price - minor[i].price) <= atr15 * cfg.equalAtr);
    if (twin) add((low ? Math.min : Math.max)(twin.price, minor[i].price), `equal ${word}s`, 15, minor[i].since);
  }
  return out;
}

// A wick through a level followed by a close back. A close that stays beyond it is a breakout, not a sweep.
function findSweep(m15, levels, buy, cfg) {
  const last = m15.length - 1;
  let best = null, breakout = false;
  for (let i = last; i >= Math.max(1, last - cfg.sweepRecent15 + 1); i--) {
    for (const L of levels) {
      if (L.since > T(m15[i])) continue;
      const through = buy ? m15[i].low < L.price && m15[i - 1].close > L.price : m15[i].high > L.price && m15[i - 1].close < L.price;
      if (!through) continue;
      let back = -1;
      for (let j = i; j <= Math.min(last, i + cfg.reclaimCandles); j++) if (buy ? m15[j].close > L.price : m15[j].close < L.price) { back = j; break; }
      if (back < 0) { breakout = true; continue; }
      const span = m15.slice(i, back + 1);
      const extreme = buy ? Math.min(...span.map(c => c.low)) : Math.max(...span.map(c => c.high));
      if (m15.slice(back + 1).some(c => (buy ? c.low < extreme : c.high > extreme))) continue;
      if (!best || L.quality > best.quality || (L.quality === best.quality && i > best.index)) best = { ...L, index: i, back, extreme };
    }
  }
  return best ? { sweep: best } : { sweep: null, breakout };
}

// A decisive candle in the trade's direction, judged against the candles before it.
function displacementAt(c, i, buy, cfg) {
  const x = c[i];
  if (!x || (buy ? x.close <= x.open : x.close >= x.open)) return 0;
  const typical = median(c.slice(Math.max(0, i - 20), i).map(body));
  if (!typical || body(x) < typical * cfg.displacementBody || body(x) < (x.high - x.low) * cfg.bodyShare) return 0;
  return body(x) / typical;
}

// The first 5m close beyond the last internal swing before the sweep's extreme.
function findShift(m5, sweep, m15, buy, cfg) {
  const from = T(m15[sweep.index]), to = T(m15[sweep.back]) + SEC.m15;
  const xi = m5.findIndex(c => T(c) >= from && T(c) < to && (buy ? c.low : c.high) === sweep.extreme);
  const start = xi >= 0 ? xi : m5.findIndex(c => T(c) >= from);
  if (start < 5) return { reason: 'no_data' };
  const pivot = findSwings(m5.slice(0, start + 1 + cfg.swing), cfg.swing)[buy ? 'highs' : 'lows'].filter(s => s.index < start).at(-1);
  if (!pivot) return { reason: 'no_choch' };
  const at = m5.findIndex((c, i) => i > start && (buy ? c.close > pivot.price : c.close < pivot.price));
  if (at < 0) return { reason: 'no_choch' };
  if (m5.length - 1 - at >= cfg.breakRecent5) return { reason: 'choch_old' };
  let strength = 0, push = -1;
  for (let i = start + 1; i <= Math.min(m5.length - 1, at + 1); i++) {
    const s = displacementAt(m5, i, buy, cfg);
    if (s > strength) { strength = s; push = i; }
  }
  if (push < 0) return { reason: 'weak_displacement' };
  return { start, at, push, strength, level: pivot.price };
}

// The imbalance and the order block the displacement left behind.
function entryZone(m5, shift, buy) {
  const gaps = [];
  for (let m = Math.max(1, shift.start); m <= Math.min(m5.length - 2, shift.push + 2); m++) {
    const a = m5[m - 1], b = m5[m + 1];
    if (buy ? b.low > a.high : b.high < a.low) gaps.push({ low: buy ? a.high : b.high, high: buy ? b.low : a.low, done: m + 1, near: Math.abs(m - shift.push) });
  }
  const fvg = gaps.sort((a, b) => a.near - b.near)[0] || null;
  const found = findOB(m5, shift.push, buy ? 'BUY' : 'SELL');
  const ob = found ? { low: found.low, high: found.high, done: shift.push } : null;
  // An order block that only touches the gap (the usual case) still counts as confluence; the gap is the entry zone.
  if (fvg && ob && (buy ? fvg.low === ob.high : fvg.high === ob.low)) return { ...fvg, fvg: true, ob: true, kind: 'fair value gap on an order block' };
  if (fvg && ob && fvg.low < ob.high && fvg.high > ob.low) return { low: Math.max(fvg.low, ob.low), high: Math.min(fvg.high, ob.high), done: fvg.done, fvg: true, ob: true, kind: 'FVG and order block' };
  if (fvg) return { ...fvg, fvg: true, ob: false, kind: 'fair value gap' };
  if (ob) return { ...ob, fvg: false, ob: true, kind: 'order block' };
  return null;
}

// Fresh: price has not come back to the zone and left again since it was made.
function zoneUse(m5, zone, from, buy) {
  let touched = false;
  for (let i = from; i < m5.length; i++) {
    const inZone = buy ? m5[i].low <= zone.high : m5[i].high >= zone.low;
    if (inZone) touched = true;
    else if (touched) return 'mitigated';
  }
  return touched ? 'touching' : 'fresh';
}

// The dealing range: the last 4h swing high and low, widened if price has since left them.
function dealingRange(h4, price, n) {
  const sw = findSwings(h4, n);
  const hi = sw.highs.at(-1), lo = sw.lows.at(-1);
  if (!hi || !lo) return null;
  const high = Math.max(hi.price, price), low = Math.min(lo.price, price);
  return { high, low, mid: (high + low) / 2 };
}

// Nearest untouched opposing liquidity ahead of the entry, nearest first. Minor 15m swings are not targets.
function targetsAhead(data, buy, entry, cfg, atr15, nowSec) {
  const side = buy ? 'high' : 'low';
  return liquidityLevels(data, side, cfg, atr15, nowSec)
    .filter(L => L.quality > 7 && (buy ? L.price > entry : L.price < entry))
    .filter(L => !data.m15.some(c => T(c) >= L.since && (buy ? c.high > L.price : c.low < L.price)))
    .sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
}

// Points are the playbook's section 12 table.
function score({ buy, bias, sweep, shift, zone, m15Broke, position, prime, newsMinutes, rr, major }, cfg) {
  const want = buy ? 'bullish' : 'bearish';
  return {
    'Higher-timeframe alignment': (bias.d1 === want ? 5 : 0) + (bias.h4 === want ? 7 : 0) + (bias.h1 === want ? 3 : 0),
    'Liquidity event quality': sweep.quality,
    'BOS/CHOCH confirmation': m15Broke ? 15 : 12,
    'Displacement quality': shift.strength >= cfg.displacementStrong && zone.fvg ? 10 : 7,
    'FVG/OB entry quality': zone.fvg && zone.ob ? 15 : zone.fvg ? 11 : 10,
    'Premium/discount': position === 'good' ? 10 : position === 'middle' ? 5 : 0,
    'Session timing': prime ? 10 : 6,
    'News and volatility': newsMinutes == null || newsMinutes > 60 ? 5 : 2,
    'Risk-to-reward and target': rr >= cfg.preferredRR && major ? 5 : 3,
  };
}

const STAGES = ['no_sweep', 'false_sweep', 'no_choch', 'choch_old', 'weak_displacement', 'no_zone', 'zone_mitigated', 'stop_not_valid', 'stop_too_wide', 'spread', 'price_ran_away', 'no_target', 'rr_too_low', 'score'];

function analyze(input, name = 'Market', now = new Date(), opts = {}) {
  const cfg = resolveSmc(opts.config);
  const symbol = opts.symbol || name;
  const nowSec = Math.floor(now.getTime() / 1000);
  const checks = { bias: false, zone: false, sweep: false, confirm: false, rr: false };
  const diag = { momentum: {}, candidates: {}, events: [] };
  let context = null;
  // The forming candle supplies the current price; anything stamped after `now` is never read.
  const price = input.m5?.findLast(c => T(c) <= nowSec)?.close ?? null;
  const none = (why, reason, extra = {}) => {
    if (reason) diag.candidates[`v5:${reason}`] = 1;
    return { hasSetup: false, decision: 'NO TRADE', reason, price, checks, direction: null, diag, context, message: `No setup on ${name}. ${why}`, ...extra };
  };

  // Data validation first: closed candles only, enough of them, and recent.
  const data = {};
  for (const tf of Object.keys(SEC)) {
    data[tf] = (input[tf] || []).filter(c => T(c) + SEC[tf] <= nowSec);
    // A few weekend ticks are not "the previous day".
    if (tf === 'd1') data[tf] = data[tf].filter(c => ![0, 6].includes(new Date(T(c) * 1000).getUTCDay()));
    if (data[tf].length < NEED[tf]) return none(`Data unavailable: not enough ${tf} history.`, 'data_unavailable', { dataUnavailable: true });
  }
  if (nowSec - (T(data.m5.at(-1)) + SEC.m5) > cfg.staleSeconds) return none('Data unavailable: the 5-minute candles are out of date.', 'data_stale', { dataUnavailable: true });

  const { d1, h4, h1, m15, m5 } = data;
  const atr15 = calcATR(m15, 14), atr1 = calcATR(h1, 14), atr5 = calcATR(m5, 14);
  const bias = { d1: structureOf(d1), h4: structureOf(h4), h1: structureOf(h1) };
  const range = dealingRange(h4, price, cfg.swing);
  const session = sessionName(cfg, nowSec);
  context = { bias, session, range, liquidityTaken: null };

  if (!opts.ignoreClock) {
    const blocked = blockedByClock(now) || outsideWindow(cfg, symbol, nowSec);
    if (blocked) return none(blocked, 'clock');
  }
  if (m5.slice(-2).some(c => c.high - c.low > atr5 * cfg.abnormalRangeAtr)) return none('Volatility is abnormal right now, so I am standing aside.', 'abnormal');

  const attempt = direction => {
    const buy = direction === 'BUY', sign = buy ? 1 : -1, want = buy ? 'bullish' : 'bearish', against = buy ? 'bearish' : 'bullish';
    const local = { bias: bias.h4 === want || (bias.h4 === 'neutral' && bias.h1 === want), zone: false, sweep: false, confirm: false, rr: false };
    const fail = (why, reason, decision = 'NO TRADE') => ({ hasSetup: false, direction, why, reason, decision, local, depth: STAGES.indexOf(reason) });

    const { sweep, breakout } = findSweep(m15, liquidityLevels(data, buy ? 'low' : 'high', cfg, atr15, nowSec), buy, cfg);
    if (!sweep) return breakout
      ? fail('Price broke a level and closed beyond it: that is a breakout, not a sweep.', 'false_sweep')
      : fail(`No recent ${buy ? 'sell-side' : 'buy-side'} liquidity has been swept.`, 'no_sweep');
    local.sweep = true;
    context.liquidityTaken = `${sweep.name} at ${fmt(sweep.price)}`;
    // Against the 4h trend only from an external level: a credible reversal location.
    if (bias.h4 === against && sweep.quality < 15) return fail('This would be against the 4h structure, and the level swept is not a major one.', 'no_sweep');

    const shift = findShift(m5, sweep, m15, buy, cfg);
    if (shift.reason === 'weak_displacement') return fail('Structure broke without displacement.', 'weak_displacement');
    if (shift.reason === 'choch_old') return fail('The 5m shift is old; I am not chasing it.', 'choch_old');
    if (shift.reason) return fail(`The ${sweep.name} was swept; waiting for a 5m change of character.`, 'no_choch', 'WAIT');
    local.confirm = true;

    const zone = entryZone(m5, shift, buy);
    if (!zone) return fail('The move left no fair value gap or order block to enter from.', 'no_zone');
    const use = zoneUse(m5, zone, Math.max(zone.done, shift.at) + 1, buy);
    if (use === 'mitigated') return fail('The entry zone has already been used.', 'zone_mitigated');
    local.zone = true;

    const entry = buy ? zone.high : zone.low;
    const stopLoss = sweep.extreme - sign * atr15 * cfg.stopBufferAtr;
    const risk = sign * (entry - stopLoss);
    if (risk <= 0 || sign * (price - stopLoss) <= 0) return fail('The stop level is no longer valid.', 'stop_not_valid');
    if (risk > atr1 * cfg.maxStopAtrH1) return fail('The stop would be too wide.', 'stop_too_wide');
    const costs = costsFor(resolveCosts(), symbol);
    const spread = opts.spread ?? costs.spread;
    if (spread > risk * cfg.maxSpreadOfRisk) return fail('The spread is too large for this stop.', 'spread');
    if (sign * (price - entry) >= risk) return fail('Price has already moved too far from the entry.', 'price_ran_away');

    const ahead = targetsAhead(data, buy, entry, cfg, atr15, nowSec);
    if (!ahead.length) return fail('There is no opposing liquidity to aim for.', 'no_target');
    const tp1 = ahead[0];
    const rr = Math.abs(tp1.price - entry) / risk;
    const netRR = (rr * risk - costs.roundTrip) / (risk + costs.roundTrip);
    if (rr < cfg.minRR || netRR < cfg.minNetRR) return fail(`The nearest opposing liquidity (${tp1.name}) is closer than 1:${cfg.minRR}.`, 'rr_too_low');
    local.rr = true;
    const tp2 = ahead.find(t => Math.abs(t.price - entry) > Math.abs(tp1.price - entry) + risk * 0.5) || null;

    const where = range ? (Math.abs(entry - range.mid) <= (range.high - range.low) * 0.05 ? 'middle' : (buy ? entry < range.mid : entry > range.mid) ? 'good' : 'bad') : 'bad';
    const w = cfg.windows[marketKey(symbol)];
    const minute = minuteIn(w.tz, nowSec);
    const m15Break = findSwings(m15.slice(0, sweep.index + 1 + cfg.swing), cfg.swing)[buy ? 'highs' : 'lows'].filter(s => s.index < sweep.index).at(-1);
    const m15Broke = !!m15Break && m15.slice(sweep.index).some(c => (buy ? c.close > m15Break.price : c.close < m15Break.price));
    const parts = score({ buy, bias, sweep, shift, zone, m15Broke, position: where, prime: w.prime.some(([a, b]) => within(minute, a, b)), newsMinutes: opts.newsMinutes, rr, major: tp1.quality >= 12 }, cfg);
    const total = Object.values(parts).reduce((a, b) => a + b, 0);
    if (total < cfg.minScore) return { ...fail(`A ${direction.toLowerCase()} scores ${total}/100, below the ${cfg.minScore} I require.`, 'score'), score: total, scoreParts: parts };

    const grade = total >= cfg.aPlusScore ? 'A+' : 'A';
    const category = bias.h4 === against ? 'reversal' : 'continuation';
    const location = where === 'good' ? (buy ? 'discount' : 'premium') : where === 'middle' ? 'equilibrium' : (buy ? 'premium' : 'discount');
    const status = use === 'touching' ? 'READY' : 'WAITING';
    const model = `${sweep.name} sweep, then 5m ${bias.h1 === want ? 'BOS' : 'CHOCH'}`;
    const target = n => entry + sign * risk * n;
    return {
      hasSetup: true, decision: direction, status, price, checks: Object.assign(checks, local), direction, diag, context,
      category, unproven: category === 'reversal', grade, confidence: total, score: total, scoreParts: parts,
      entry, stopLoss, takeProfit: tp1.price, takeProfit2: tp2?.price ?? null, target1R: target(1), target2R: target(2), target3R: target(3),
      ratio: rr >= 3 ? '1:3' : '1:2', rr: Math.round(rr * 100) / 100, netRR: Math.round(netRR * 100) / 100, costs,
      target: { price: tp1.price, source: tp1.name }, session, model, location,
      zoneKind: 'respected', zoneType: buy ? 'demand' : 'supply', zoneTf: '5m', zoneHigh: zone.high, zoneLow: zone.low, fresh: use === 'fresh',
      liquidity: { price: sweep.price, kind: sweep.name, minutesAgo: Math.round((nowSec - T(m15[sweep.index])) / 60) },
      confirmation: `5m close through ${fmt(shift.level)} with displacement`,
      biasText: `D1 ${bias.d1}, H4 ${bias.h4}, H1 ${bias.h1}`,
      bosLevel: shift.level, setupText: model, entryKinds: [zone.kind], zoneSource: 'smc',
      checklist: [...Object.entries(parts).map(([k, v]) => [`${k}: ${v}`, v > 0]), ['Liquidity swept and reclaimed', true], ['5m shift with displacement', true], [`At least 1:${cfg.minRR} to real liquidity`, true]],
      missing: Object.entries(parts).filter(([, v]) => v === 0).map(([k]) => `no points for ${k.toLowerCase()}`),
      tags: ['h1_sweep', buy ? 'liq_sweep_ssl' : 'liq_sweep_bsl', 'displacement', 'choch', zone.fvg && 'fvg', zone.ob && 'ob', category, grade === 'A+' && 'a_plus'].filter(Boolean),
      strategiesUsed: ['Liquidity sweep', 'Displacement', '5m structure shift', zone.kind, location],
      invalidAt: sweep.extreme, obBoundary: buy ? zone.low : zone.high,
      opportunityId: `${direction}:${T(m15[sweep.index])}:${fmt(sweep.price)}`,
      signals: { sweep: true, primary: category, others: [], conflicting: [] },
    };
  };

  // opts.allow limits the directions looked at (the weekly regime experiment).
  const results = ['BUY', 'SELL'].filter(d => !opts.allow || opts.allow.includes(d)).map(attempt);
  if (!results.length) return none('No direction is allowed by the weekly regime.', 'regime');
  const found = results.filter(r => r.hasSetup).sort((a, b) => b.score - a.score);
  if (found.length) return found[0];
  const best = results.sort((a, b) => b.depth - a.depth || Number(b.local.bias) - Number(a.local.bias))[0];
  Object.assign(checks, best.local);
  return none(best.why, best.reason, { tried: Object.fromEntries(results.map(r => [r.direction, r.reason])), decision: best.decision, direction: best.direction, score: best.score ?? null });
}

async function evaluateStrategies(symbol, name = symbol, opts = {}) {
  // Enough 5m history to still have a full chart on Monday after the weekend is removed.
  const [d1, h4, h1, m15, m5] = await Promise.all([['1d', 200], ['4h', 260], ['1h', 400], ['15m', 500], ['5m', 1500]]
    .map(async ([tf, n]) => { const c = await getCandles(symbol, tf, n); return tf === '1d' || tf === '4h' ? c : tradingCandles(symbol, c); }));
  return analyze({ d1, h4, h1, m15, m5 }, name, new Date(), { symbol, ...opts });
}

module.exports = { analyze, evaluateStrategies, structureOf, findSweep, findShift, entryZone, zoneUse, dealingRange, liquidityLevels, outsideWindow, sessionName, score };
