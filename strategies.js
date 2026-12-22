// Ren's strategy (playbook-v3, knowledge/liquidity-sweeps.md), sequence:
//   4h   context   structure (HH/HL, LH/LL or ranging), premium/discount, supply/demand zones
//   1h   event     liquidity sweep at a meaningful level, displacement, break of structure (continuation)
//                  or change of character (reversal), order block, fair value gap
//   15m  entry     price retraces into the order block, then a 15m BOS or rejection confirms
// Stop beyond the sweep or the order block, target the next opposing liquidity (1:2 or better).
// Graded A+ or B; reversals are flagged unproven. Only closed candles count. No AI decides anything.
const { getCandles, calcATR } = require('./indicators');

const SETTINGS = {
  swing: 3,            // candles each side that make a swing high or low
  htfBosRecent: 60,    // a 4h BOS older than this many candles is stale
  sweepRecent: 12,     // the 15m sweep must be within the last N closed candles
  equalAtr: 0.15,      // swing points this close (in 15m ATR) count as equal highs/lows
  liquidityNearZoneAtr: 1.0, // the swept level must be inside or within this many ATR of the zone
  maxEntryAtr: 1.0,    // price may be at most this many 15m ATRs from entry
  stopBufferAtr: 0.1,  // room beyond the stop reference
  maxRiskAtr1h: 1.5,   // the stop may be at most this many 1h ATRs away ("keep it small")
  minRR: 2,            // reject anything lower than 1:2
  rejectionWick: 0.5,  // a rejection candle's wick is at least this share of its range
  swingHtf: 2,         // swing width on 1h and 4h
  h1SweepRecent: 24,   // the 1h sweep must be within the last N closed 1h candles
  displacementBody: 1.5, // displacement body vs typical 1h body
  displacementRange: 1.2, // displacement range vs 1h ATR
  momentumH4Atr: 2,    // 4h net move over 6 candles, in 4h ATR, for 'strong momentum'
  opposingZoneAtr: 1.5, // no opposing 4h zone within this many 4h ATR ahead
  momentumRecent: 14,  // the impulse must be within the last N closed 1h candles
  maxLegAtr: 10,       // an impulse leg longer than this (1h ATR) is extended: do not chase
  minEfficiency: 0.2,  // trend efficiency of the last 20 1h closes; below it is chop
  maxPriorTests: 1,    // a zone tested more than this many times is skipped
};

// Nairobi clock: no new setups in the rollover, or late on Friday before the close.
const NAIROBI = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false });
function blockedByClock(now = new Date()) {
  const parts = Object.fromEntries(NAIROBI.formatToParts(now).map(p => [p.type, p.value]));
  const minutes = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  if (minutes >= 45 && minutes < 120) return 'It is the rollover window (12:45 to 2:00 AM Nairobi). I do not open setups now.';
  if (parts.weekday === 'Fri' && minutes >= 20 * 60) return 'The Friday close is near. I do not open new setups this late.';
  return null;
}

const isBuy = d => d === 'BUY';

// A swing is only known once "swing" candles have closed after it.
function findSwings(candles, n = SETTINGS.swing) {
  const highs = [], lows = [];
  for (let i = n; i < candles.length - n; i++) {
    const around = [...candles.slice(i - n, i), ...candles.slice(i + 1, i + n + 1)];
    if (around.every(c => c.high < candles[i].high)) highs.push({ index: i, price: candles[i].high });
    if (around.every(c => c.low > candles[i].low)) lows.push({ index: i, price: candles[i].low });
  }
  return { highs, lows };
}

// The most recent candle close beyond the last swing high or low.
function findBOS(candles, swings, n = SETTINGS.swing, recent = SETTINGS.bosRecent) {
  let event = null;
  const broken = new Set();
  for (let i = 0; i < candles.length; i++) {
    for (const [list, direction] of [[swings.highs, 'BUY'], [swings.lows, 'SELL']]) {
      const level = list.filter(s => s.index + n < i).at(-1);
      if (!level || broken.has(level)) continue;
      const through = isBuy(direction) ? candles[i].close > level.price : candles[i].close < level.price;
      if (through) {
        broken.add(level);
        event = { direction, level: level.price, index: i };
      }
    }
  }
  return event && candles.length - 1 - event.index < recent ? event : null;
}

// Line through the last two swing lows (rising) or swing highs (falling).
// It holds while no candle since has closed through it.
function findTrendline(candles, swings, direction) {
  const [a, b] = (isBuy(direction) ? swings.lows : swings.highs).slice(-2);
  if (!a || !b) return null;
  if (isBuy(direction) ? b.price <= a.price : b.price >= a.price) return null;

  const slope = (b.price - a.price) / (b.index - a.index);
  const at = i => b.price + slope * (i - b.index);
  for (let i = b.index + 1; i < candles.length; i++) {
    if (isBuy(direction) ? candles[i].close < at(i) : candles[i].close > at(i)) return null;
  }
  return { direction, level: at(candles.length - 1) };
}

// A tight base followed by a strong move away leaves a zone.
function findZones(candles) {
  const zones = [];
  for (let i = 5; i < candles.length - 5; i++) {
    const base = candles.slice(i - 5, i);
    const high = Math.max(...base.map(c => c.high));
    const low = Math.min(...base.map(c => c.low));
    const average = base.reduce((sum, c) => sum + (c.high - c.low), 0) / base.length;
    const move = candles[i + 5].close - candles[i].close;
    if (high - low < average * 3 && Math.abs(move) > average * 2) {
      zones.push({ type: move > 0 ? 'demand' : 'supply', high, low, formed: i + 5 });
    }
  }
  return zones;
}

const trim = c => c.slice(0, -1); // drop the forming candle

const overlaps = (c, z) => c.low <= z.high && c.high >= z.low;

// Overlapping zones from one formation are the same zone: keep the tightest.
function distinctZones(zones) {
  const kept = [];
  for (const z of zones) {
    const twin = kept.find(k => k.type === z.type && Math.abs(k.formed - z.formed) <= 8 && k.low <= z.high && k.high >= z.low);
    if (!twin) kept.push(z);
    else if (z.high - z.low < twin.high - twin.low) kept[kept.indexOf(twin)] = z;
  }
  return kept;
}

// Judge a zone on its own timeframe's closes (playbook section 4): it fails when a
// candle closes beyond its far edge, and flips; closing back across it cancels the failure.
// Tests are earlier visits of price into the zone, not counting the visit happening now.
function zoneState(candles, zone, recent) {
  const demand = zone.type === 'demand';
  let brokenAt = -1;
  for (let i = zone.formed + 1; i < candles.length; i++) {
    const c = candles[i];
    if (brokenAt < 0) {
      if (demand ? c.close < zone.low : c.close > zone.high) brokenAt = i;
    } else if (demand ? c.close > zone.high : c.close < zone.low) {
      return null;
    }
  }
  const from = (brokenAt < 0 ? zone.formed : brokenAt) + 1;
  let visits = 0, inVisit = false, lastVisitEnd = -1;
  for (let i = from; i < candles.length; i++) {
    if (overlaps(candles[i], zone)) { if (!inVisit) visits++; inVisit = true; lastVisitEnd = i; } else inVisit = false;
  }
  const visitingNow = lastVisitEnd >= candles.length - recent;
  return {
    failed: brokenAt >= 0,
    direction: (zone.type === 'demand') === (brokenAt < 0) ? 'BUY' : 'SELL',
    priorTests: Math.max(0, visits - (visitingNow ? 1 : 0)),
  };
}

// Equal highs/lows count as clearer liquidity than a lone swing.
function liquidityLevels(swings, direction, atr, n = SETTINGS.swing, before = Infinity) {
  const list = (isBuy(direction) ? swings.lows : swings.highs).filter(s => s.index + n < before);
  return list.map(s => ({ ...s, equal: list.some(o => o !== s && Math.abs(o.price - s.price) <= atr * SETTINGS.equalAtr) }));
}

function wickShare(c, direction) {
  const range = c.high - c.low;
  if (range <= 0) return 0;
  return (isBuy(direction) ? Math.min(c.open, c.close) - c.low : c.high - Math.max(c.open, c.close)) / range;
}

// ---- playbook-v3 -------------------------------------------------------------------------
// H4 context -> H1 liquidity event -> H1 displacement + structure shift -> M15 retrace -> entry.

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const body = c => Math.abs(c.close - c.open);
const fmt = v => v.toFixed(v > 100 ? 2 : 5);

// HH+HL = bullish, LH+LL = bearish, anything else = ranging. Dealing range = last swing high to last swing low.
function h4Context(closed4, price) {
  const sw = findSwings(closed4, SETTINGS.swingHtf);
  const [h1, h2] = sw.highs.slice(-2).reverse(), [l1, l2] = sw.lows.slice(-2).reverse();
  if (!h2 || !l2) return null;
  const bullish = h1.price > h2.price && l1.price > l2.price;
  const bearish = h1.price < h2.price && l1.price < l2.price;
  const structure = bullish ? 'bullish' : bearish ? 'bearish' : 'ranging';
  const mid = (h1.price + l1.price) / 2;
  const location = price > mid ? 'premium' : 'discount';
  return { structure, swings: sw, rangeHigh: h1.price, rangeLow: l1.price, mid, location };
}

// The last candle before the displacement that closed against it.
function findOB(c, k, direction) {
  for (let i = k - 1; i >= Math.max(0, k - 5); i--) {
    if (isBuy(direction) ? c[i].close < c[i].open : c[i].close > c[i].open) return { index: i, high: c[i].high, low: c[i].low };
  }
  return null;
}

function findFVG(c, k, direction) {
  for (const m of [k, k - 1, k + 1]) {
    if (m < 1 || m + 1 >= c.length) continue;
    if (isBuy(direction) && c[m + 1].low > c[m - 1].high) return { low: c[m - 1].high, high: c[m + 1].low };
    if (!isBuy(direction) && c[m + 1].high < c[m - 1].low) return { low: c[m + 1].high, high: c[m - 1].low };
  }
  return null;
}

// The H1 story for one direction: sweep, displacement, structure shift, OB, FVG.
function h1Story(closed1, ctx, h4Zones, atr1, direction) {
  const sign = isBuy(direction) ? 1 : -1;
  const sw = findSwings(closed1, SETTINGS.swingHtf);
  const levels = liquidityLevels(sw, direction, atr1, SETTINGS.swingHtf);
  const last = closed1.length - 1;
  for (let j = last - 1; j >= Math.max(0, last - SETTINGS.h1SweepRecent); j--) {
    const c = closed1[j];
    const hits = levels.filter(l => l.index + SETTINGS.swingHtf < j && (isBuy(direction) ? c.low < l.price && c.close > l.price : c.high > l.price && c.close < l.price));
    for (const level of hits) {
      // Breakout, not a sweep: a later close back beyond the level.
      if (closed1.slice(j + 1).some(x => (isBuy(direction) ? x.close < level.price : x.close > level.price))) continue;
      // Meaningful: equal highs/lows, or at an H4 swing, or into an H4 zone of the right type.
      const h4Swing = (isBuy(direction) ? ctx.swings.lows : ctx.swings.highs).some(s => Math.abs(s.price - level.price) <= atr1 * 0.75);
      const zone = h4Zones.find(z => z.type === (isBuy(direction) ? 'demand' : 'supply') && level.price <= z.high + atr1 && level.price >= z.low - atr1);
      if (!(level.equal || h4Swing || zone)) continue;
      const bodies = closed1.slice(Math.max(0, j - 20), j).map(body);
      const typical = median(bodies);
      let k = -1;
      for (let i = j; i <= Math.min(last, j + 4); i++) {
        const d = closed1[i];
        const wayUp = isBuy(direction) ? d.close > d.open : d.close < d.open;
        if (wayUp && body(d) >= typical * SETTINGS.displacementBody && d.high - d.low >= atr1 * SETTINGS.displacementRange) { k = i; break; }
      }
      if (k < 0) continue;
      // Structure shift: a close beyond the last opposing swing before the sweep.
      const opp = (isBuy(direction) ? sw.highs : sw.lows).filter(s => s.index < j).at(-1);
      if (!opp) continue;
      const shiftAt = closed1.findIndex((x, i) => i >= j && i <= Math.min(last, k + 3) && (isBuy(direction) ? x.close > opp.price : x.close < opp.price));
      if (shiftAt < 0) continue;
      const ob = findOB(closed1, k, direction);
      if (!ob) continue;
      // The order block fails when a later 1h close goes through its far side.
      if (closed1.slice(k + 1).some(x => (isBuy(direction) ? x.close < ob.low : x.close > ob.high))) continue;
      return { sweepIndex: j, level, equal: level.equal, h4Zone: zone || null, displacement: k, shiftAt, shiftLevel: opp.price, ob, fvg: findFVG(closed1, k, direction), sweepExtreme: isBuy(direction) ? c.low : c.high, sign };
    }
  }
  return null;
}

// Continuation without a sweep: a clear 4H trend with momentum, a 1H impulse that breaks structure and leaves
// an order block/FVG, then a controlled pullback. No sweep is required. [unproven: test separately]
function momentumStory(closed1, closed4, ctx, h4Zones, atr1, atr4, direction) {
  const sign = isBuy(direction) ? 1 : -1;
  const wantStructure = isBuy(direction) ? 'bullish' : 'bearish';
  if (ctx.structure !== wantStructure || !atr4) return null;
  // H4 momentum: net move over the last 6 closed 4h candles of at least 2 H4 ATR, in the trend direction.
  if (closed4.length < 8 || sign * (closed4.at(-1).close - closed4.at(-7).close) < SETTINGS.momentumH4Atr * atr4) return null;
  const price = closed1.at(-1).close;
  // No major opposing 4h zone immediately ahead.
  if (h4Zones.some(z => z.type === (isBuy(direction) ? 'supply' : 'demand') && sign * ((isBuy(direction) ? z.low : z.high) - price) > -atr4 * 0.25 && sign * ((isBuy(direction) ? z.low : z.high) - price) < atr4 * SETTINGS.opposingZoneAtr)) return null;
  const sw = findSwings(closed1, SETTINGS.swingHtf);
  const last = closed1.length - 1;
  for (let k = last - 2; k >= Math.max(21, last - SETTINGS.momentumRecent); k--) {
    const d = closed1[k];
    const typical = median(closed1.slice(k - 20, k).map(body));
    const impulse = (isBuy(direction) ? d.close > d.open : d.close < d.open) && body(d) >= typical * SETTINGS.displacementBody && d.high - d.low >= atr1 * SETTINGS.displacementRange;
    if (!impulse) continue;
    // Break of meaningful structure: a close beyond the last opposing swing before the impulse.
    const opp = (isBuy(direction) ? sw.highs : sw.lows).filter(x => x.index + SETTINGS.swingHtf < k).at(-1);
    if (!opp || closed1.slice(k - 6, k).some(x => (isBuy(direction) ? x.close > opp.price : x.close < opp.price))) continue; // the break must be this impulse
    if (!(isBuy(direction) ? d.close > opp.price : d.close < opp.price) && !closed1.slice(k + 1, k + 3).some(x => (isBuy(direction) ? x.close > opp.price : x.close < opp.price))) continue;
    const after = closed1.slice(k + 1);
    if (after.length < 2) continue; // wait for the pullback to show
    const ob = findOB(closed1, k, direction);
    if (!ob) continue;
    if (after.some(x => (isBuy(direction) ? x.close < ob.low : x.close > ob.high))) continue;
    // Impulse leg and the pullback from its extreme.
    const origin = isBuy(direction) ? Math.min(...closed1.slice(k - 6, k + 1).map(x => x.low)) : Math.max(...closed1.slice(k - 6, k + 1).map(x => x.high));
    const extreme = isBuy(direction) ? Math.max(...closed1.slice(k).map(x => x.high)) : Math.min(...closed1.slice(k).map(x => x.low));
    const leg = sign * (extreme - origin);
    if (leg <= 0 || leg > atr1 * SETTINGS.maxLegAtr) continue; // extended: do not chase
    const extremeAt = closed1.findIndex((x, i) => i >= k && (isBuy(direction) ? x.high === extreme : x.low === extreme));
    const pb = closed1.slice(extremeAt + 1);
    if (pb.length < 2) continue; // the pullback has not started
    const pullbackEnd = isBuy(direction) ? Math.min(...pb.map(x => x.low)) : Math.max(...pb.map(x => x.high));
    const depth = sign * (extreme - pullbackEnd) / leg;
    if (depth > 0.79) continue; // too deep: the structure is damaged
    // An opposing displacement during the pullback means it is not a controlled retracement.
    if (closed1.slice(extremeAt + 1).some(x => (isBuy(direction) ? x.close < x.open : x.close > x.open) && body(x) >= typical * SETTINGS.displacementBody && x.high - x.low >= atr1 * SETTINGS.displacementRange)) continue;
    // Healthy trend, not chop: efficiency of the 20 closes up to and including the impulse.
    const win = closed1.slice(k - 19, k + 1);
    const path = win.slice(1).reduce((a, x, i) => a + Math.abs(x.close - win[i].close), 0);
    if (!path || Math.abs(win.at(-1).close - win[0].close) / path < SETTINGS.minEfficiency) continue;
    return { type: 'momentum', sweepIndex: k, level: { price: opp.price, equal: false }, equal: false, h4Zone: null, displacement: k, shiftAt: k, shiftLevel: opp.price, ob, fvg: findFVG(closed1, k, direction),
      sweepExtreme: isBuy(direction) ? Math.min(ob.low, pullbackEnd) : Math.max(ob.high, pullbackEnd), sign, depth, shallow: depth < 0.3 };
  }
  return null;
}


function analyze({ h4, h1, m15 }, name = 'Market', now = new Date()) {
  const closed15 = trim(m15), closed1 = trim(h1), closed4 = trim(h4);
  const price = m15.at(-1).close;
  const atr = calcATR(closed15, 14), atr1 = calcATR(closed1, 14), atr4 = calcATR(closed4, 14);
  const checks = { bias: false, zone: false, sweep: false, confirm: false, rr: false };
  if (closed15.length < 60 || closed1.length < 40 || closed4.length < 30 || !atr || !atr1) {
    return { hasSetup: false, price, checks, message: `${name}: not enough price history yet.` };
  }
  const none = (why, direction = null) => ({ hasSetup: false, price, checks, direction, message: `No setup on ${name}. ${why}` });

  const clock = blockedByClock(now);
  if (clock) return none(clock);

  // 1. H4 context: structure, location, zones.
  const ctx = h4Context(closed4, price);
  if (!ctx) return none('The 4h chart does not show enough swings to read the structure yet.');
  const h4Zones = distinctZones(findZones(closed4)).filter(z => { const s = zoneState(closed4, z, 4); return s && !s.failed && s.priorTests <= SETTINGS.maxPriorTests; });
  checks.bias = ctx.structure !== 'ranging';
  checks.zone = h4Zones.length > 0;
  const trendDir = ctx.structure === 'bullish' ? 'BUY' : ctx.structure === 'bearish' ? 'SELL' : null;

  // Candidate directions: with the trend (continuation) and against it or from a range (reversal).
  const options = [];
  for (const direction of ['BUY', 'SELL']) {
    const category = direction === trendDir ? 'continuation' : 'reversal';
    const goodSide = isBuy(direction) ? ctx.location === 'discount' : ctx.location === 'premium';
    options.push({ direction, category, goodSide });
  }
  let sawLocationBlock = false, sawStory = false;
  const candidates = [];
  for (const o of options) {
    if (o.goodSide) { const st = h1Story(closed1, ctx, h4Zones, atr1, o.direction); if (st) candidates.push([o, st]); } else sawLocationBlock = true;
    // Continuation without a sweep is its own category; it does not need the discount/premium rule.
    if (o.category === 'continuation') { const st = momentumStory(closed1, closed4, ctx, h4Zones, atr1, atr4, o.direction); if (st) candidates.push([{ ...o, category: 'momentum' }, st]); }
  }
  for (const [o, story] of candidates) {
    const sign = isBuy(o.direction) ? 1 : -1;
    sawStory = true;
    // A reversal must sit at an H4 zone. A reversal against a clear trend has no extra rule beyond that.
    if (o.category === 'reversal' && !story.h4Zone) continue;
    checks.sweep = true;

    // 3. M15: retrace into the OB/FVG, then confirmation.
    const area = { high: story.ob.high, low: story.ob.low };
    const startH = Math.max(0, closed15.length - ((closed1.length - 1 - story.displacement) * 4 + 3));
    let tap = -1, visitEnd = -1;
    for (let i = closed15.length - 1; i >= startH; i--) {
      if (overlaps(closed15[i], area)) { if (visitEnd < 0) visitEnd = i; tap = i; } else if (visitEnd >= 0) break;
    }
    if (tap < 0) continue; // price has not come back yet (the latest visit into the block is the one that counts)
    // Closes through the far side of the OB after the tap: the block failed.
    if (closed15.slice(tap).some(c => (isBuy(o.direction) ? c.close < area.low : c.close > area.high))) continue;

    const swings15 = findSwings(closed15);
    const structure = liquidityLevels(swings15, isBuy(o.direction) ? 'SELL' : 'BUY', atr, SETTINGS.swing, tap + 1).at(-1);
    const bosIndex = structure ? closed15.findIndex((c, i) => i > tap && (isBuy(o.direction) ? c.close > structure.price : c.close < structure.price)) : -1;
    const bos = bosIndex > -1;
    const rejection = closed15.slice(tap, visitEnd + 4).some(c => wickShare(c, o.direction) >= SETTINGS.rejectionWick && (isBuy(o.direction) ? c.close > (c.high + c.low) / 2 : c.close < (c.high + c.low) / 2));
    if (!bos && !rejection) continue; // touching the zone is not enough
    checks.confirm = true;

    const entry = bos ? structure.price : (isBuy(o.direction) ? area.high : area.low);
    if (Math.abs(price - entry) > atr * SETTINGS.maxEntryAtr) { sawStory = 'far'; continue; }
    const buffer = atr1 * SETTINGS.stopBufferAtr;
    const extreme = isBuy(o.direction) ? Math.min(story.sweepExtreme, area.low) : Math.max(story.sweepExtreme, area.high);
    const stopLoss = extreme - sign * buffer;
    const risk = sign * (entry - stopLoss);
    if (risk <= 0 || sign * (price - stopLoss) <= 0) continue;
    if (sign * (price - entry) >= risk) continue;

    // 4. Target: nearest opposing liquidity on 15m/1h/4h, or an unbroken opposing zone.
    const ahead = [];
    for (const [candles, swings] of [[closed1, findSwings(closed1, SETTINGS.swingHtf)], [closed4, ctx.swings]]) {
      for (const sw of (isBuy(o.direction) ? swings.highs : swings.lows)) {
        if (sign * (sw.price - entry) > 0 && !candles.slice(sw.index + 1).some(c => (isBuy(o.direction) ? c.close > sw.price : c.close < sw.price))) ahead.push(sw.price);
      }
    }
    for (const z of findZones(closed1)) {
      if (z.type !== (isBuy(o.direction) ? 'supply' : 'demand')) continue;
      if (closed1.slice(z.formed + 1).some(c => (isBuy(o.direction) ? c.close > z.high : c.close < z.low))) continue;
      const e = isBuy(o.direction) ? z.low : z.high;
      if (sign * (e - entry) > 0) ahead.push(e);
    }
    const nearest = ahead.length ? Math.min(...ahead.map(p => Math.abs(p - entry))) : Infinity;
    const room = nearest / risk;
    if (room < SETTINGS.minRR) { sawStory = 'rr'; continue; }
    checks.rr = true;
    const ratio = room >= 3 ? '1:3' : '1:2';

    // Grade: A+ has everything; B is missing one thing; more is no trade.
    const missing = [
      !story.fvg && 'no fair value gap with the order block',
      !bos && 'no 15m break of structure (rejection only)',
      o.category === 'continuation' && !story.h4Zone && 'no 4h zone at the sweep',
      o.category === 'reversal' && 'reversal against the 4h structure (unproven, needs backtesting)',
    ].filter(Boolean);
    if (missing.length > 1) { sawStory = 'missing:' + missing.join(' and '); continue; }
    const grade = missing.length ? 'B' : 'A+';

    if (o.category === 'momentum' && story.shallow && !bos) { sawStory = 'shallow'; continue; } // a shallow pullback needs a structural confirmation

    const checklist = [
      ['4h structure and location read', true],
      o.category === 'momentum' ? ['4h trend with momentum and no opposing 4h zone close ahead', true] : [`${o.direction === 'BUY' ? 'Buying in discount' : 'Selling in premium'} of the 4h range`, true],
      o.category === 'momentum' ? ['Impulse not extended, pullback controlled (not chasing)', true] : ['1h liquidity sweep at a meaningful level', true],
      ['1h displacement candle', true],
      [o.category === 'reversal' ? '1h change of character' : '1h break of structure', true],
      ['Order block identified', true],
      ['Fair value gap with the move', !!story.fvg],
      ['15m retrace into the zone', true],
      ['15m confirmation (BOS or rejection)', true],
      ['Stop beyond structural invalidation', true],
      ['Target at opposing liquidity, 1:2 or better', true],
    ];
    const tags = [
      ...(o.category === 'momentum' ? ['no_sweep'] : ['h1_sweep', isBuy(o.direction) ? 'liq_sweep_ssl' : 'liq_sweep_bsl']), 'displacement', o.category === 'reversal' ? 'choch' : 'bos_h1', 'ob',
      story.fvg && 'fvg', story.h4Zone && 'h4_zone', bos && 'bos_15m', rejection && 'rejection', o.category, grade === 'A+' && 'a_plus',
    ].filter(Boolean);
    const zoneType = isBuy(o.direction) ? 'demand' : 'supply';
    const high = Math.max(area.high, story.fvg ? story.fvg.high : -Infinity), low = Math.min(area.low, story.fvg ? story.fvg.low : Infinity);
    const target = n => entry + sign * risk * n;
    const unproven = o.category !== 'continuation';
    return {
      hasSetup: true, price, checks, direction: o.direction, category: o.category, unproven, grade, confidence: grade === 'A+' ? 80 : 55, missing, checklist,
      entry, stopLoss, target1R: target(1), target2R: target(2), target3R: target(3), ratio,
      zoneKind: 'respected', zoneType, zoneTf: '1h', zoneHigh: high, zoneLow: low, fresh: true,
      liquidity: { price: story.level.price, kind: o.category === 'momentum' ? 'no sweep: impulse broke 1h structure' : story.equal ? (isBuy(o.direction) ? 'equal lows' : 'equal highs') : (isBuy(o.direction) ? 'swing low' : 'swing high'), minutesAgo: (closed1.length - story.sweepIndex) * 60 },
      confirmation: bos ? `15m break of structure at ${fmt(structure.price)}` : 'rejection candle at the order block',
      biasText: `4h ${ctx.structure} (${ctx.location} of the range ${fmt(ctx.rangeLow)} to ${fmt(ctx.rangeHigh)})${o.category === 'reversal' ? ', trading a reversal' : o.category === 'momentum' ? ', momentum continuation without a sweep' : ''}`,
      tags,
      strategiesUsed: [o.category === 'momentum' ? 'Momentum continuation (no sweep)' : 'H1 liquidity sweep', 'H1 displacement', o.category === 'reversal' ? 'H1 change of character' : 'H1 break of structure', `Order block (1h)`, story.fvg && 'Fair value gap', story.h4Zone && 'H4 supply/demand zone', bos && 'Break of structure (15m)', rejection && 'Rejection candle (15m)'].filter(Boolean),
      invalidAt: isBuy(o.direction) ? area.low : area.high,
    };
  }

  if (typeof sawStory === 'string') {
    if (sawStory === 'far') return none('A setup formed, but price has already moved too far from the entry.');
    if (sawStory === 'wide') return none('A setup formed, but the stop would be too wide, so I am skipping it.');
    if (sawStory === 'shallow') return none('A momentum pullback formed but it is shallow and has no 15m break of structure yet, so I am not forcing it.');
    if (sawStory === 'rr') return none('A setup formed, but the next liquidity is below the 1:2 minimum.');
    if (sawStory.startsWith('missing:')) return none(`Too much is missing: ${sawStory.slice(8)}.`);
  }
  if (!checks.sweep) {
    if (!sawStory && sawLocationBlock && !trendDir) return none(`The 4h is ranging and I see no 1h sweep with displacement at a 4h zone. Waiting.`);
    return none(`4h is ${ctx.structure}, price is in ${ctx.location}. I am waiting for either a 1h liquidity sweep with displacement and a structure shift, or (in a strong trend) a clean 1h impulse that breaks structure followed by a controlled pullback.`, trendDir);
  }
  if (!checks.confirm) return none('The 1h setup is there, but price has not retraced into the order block with a 15m confirmation yet.', trendDir);
  return none('The setup does not pass the checks yet.', trendDir);
}

async function evaluateStrategies(symbol, name = symbol) {
  const [h4, h1, m15] = await Promise.all([
    getCandles(symbol, '4h', 120),
    getCandles(symbol, '1h', 200),
    getCandles(symbol, '15m', 300),
  ]);
  return analyze({ h4, h1, m15 }, name);
}

module.exports = { evaluateStrategies, analyze, blockedByClock, findSwings, findBOS, findTrendline, findZones };
