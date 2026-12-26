// Ren's strategy (playbook-v3, knowledge/liquidity-sweeps.md), sequence:
//   4h   context   structure (HH/HL, LH/LL or ranging), premium/discount, supply/demand zones
//   1h   event     liquidity sweep at a meaningful level, displacement, break of structure (continuation)
//                  or change of character (reversal), order block, fair value gap
//   15m  entry     price retraces into the order block, then a 15m BOS or rejection confirms
// Stop beyond the sweep or the order block, target the next opposing liquidity (1:2 or better).
// Graded A+ or B (momentum: a 100-point score); reversals and momentum are flagged unproven. Only closed candles count. No AI decides anything.
const { getCandles, calcATR } = require('./indicators');

const { resolve, costsFor } = require('./strategyConfig');

// All thresholds live in strategyConfig.js. analyze() swaps in a per-call configuration (used by the backtester).
let SETTINGS = resolve();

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
function h1Story(closed1, ctx, h4Zones, atr1, direction, events = []) {
  const sign = isBuy(direction) ? 1 : -1;
  const sw = findSwings(closed1, SETTINGS.swingHtf);
  const levels = liquidityLevels(sw, direction, atr1, SETTINGS.swingHtf);
  const last = closed1.length - 1;
  for (let j = last - 1; j >= Math.max(0, last - SETTINGS.h1SweepRecent); j--) {
    const c = closed1[j];
    const hits = levels.filter(l => l.index + SETTINGS.swingHtf < j && (isBuy(direction) ? c.low < l.price && c.close > l.price : c.high > l.price && c.close < l.price));
    for (const level of hits) {
      const evId = `sweep:${direction}:${c.t ?? j}:${level.price}`;
      const ev = stage => events.push({ id: evId, stage, sweep: true });
      ev('sweep');
      // Breakout, not a sweep: a later close back beyond the level.
      if (closed1.slice(j + 1).some(x => (isBuy(direction) ? x.close < level.price : x.close > level.price))) { ev('breakout'); continue; }
      // Meaningful: equal highs/lows, or at an H4 swing, or into an H4 zone of the right type.
      const h4Swing = (isBuy(direction) ? ctx.swings.lows : ctx.swings.highs).some(s => Math.abs(s.price - level.price) <= atr1 * 0.75);
      const zone = h4Zones.find(z => z.type === (isBuy(direction) ? 'demand' : 'supply') && level.price <= z.high + atr1 && level.price >= z.low - atr1);
      if (!(level.equal || h4Swing || zone)) { ev('not_meaningful'); continue; }
      const bodies = closed1.slice(Math.max(0, j - 20), j).map(body);
      const typical = median(bodies);
      let k = -1;
      for (let i = j; i <= Math.min(last, j + 4); i++) {
        const d = closed1[i];
        const wayUp = isBuy(direction) ? d.close > d.open : d.close < d.open;
        if (wayUp && body(d) >= typical * SETTINGS.displacementBody && d.high - d.low >= atr1 * SETTINGS.displacementRange) { k = i; break; }
      }
      if (k < 0) { ev('no_displacement'); continue; }
      // Structure shift: a close beyond the last opposing swing before the sweep.
      const opp = (isBuy(direction) ? sw.highs : sw.lows).filter(s => s.index < j).at(-1);
      if (!opp) { ev('no_shift'); continue; }
      const shiftAt = closed1.findIndex((x, i) => i >= j && i <= Math.min(last, k + 3) && (isBuy(direction) ? x.close > opp.price : x.close < opp.price));
      if (shiftAt < 0) { ev('no_shift'); continue; }
      const ob = findOB(closed1, k, direction);
      if (!ob) { ev('no_ob'); continue; }
      // The order block fails when a later 1h close goes through its far side.
      if (closed1.slice(k + 1).some(x => (isBuy(direction) ? x.close < ob.low : x.close > ob.high))) { ev('ob_failed'); continue; }
      ev('story');
      return { sweepIndex: j, level, equal: level.equal, h4Zone: zone || null, displacement: k, shiftAt, shiftLevel: opp.price, ob, fvg: findFVG(closed1, k, direction), sweepExtreme: isBuy(direction) ? c.low : c.high, sign };
    }
  }
  return null;
}

// ---- swing classification -------------------------------------------------------------------------------
// Internal swings are every small swing (width swingHtf). External (major) swings are wider (majorSwingWidth) and
// stand out from the preceding candles by minSwingProminenceAtr. A swing is only known once its width has closed
// after it, so nothing here looks at candles that did not exist yet.
function majorSwings(candles, atr) {
  const m = SETTINGS.momentum;
  const sw = findSwings(candles, m.majorSwingWidth);
  const prom = (i, high) => {
    const seg = candles.slice(Math.max(0, i - m.prominenceLookback), i + 1);
    return high ? candles[i].high - Math.min(...seg.map(c => c.low)) : Math.max(...seg.map(c => c.high)) - candles[i].low;
  };
  return {
    highs: sw.highs.filter(x => prom(x.index, true) >= m.minSwingProminenceAtr * atr),
    lows: sw.lows.filter(x => prom(x.index, false) >= m.minSwingProminenceAtr * atr),
  };
}
function classifySwings(candles, atr) {
  const internal = findSwings(candles, SETTINGS.swingHtf), major = majorSwings(candles, atr);
  const tag = (list, ext) => list.map(x => ({ ...x, external: ext.some(e => e.index === x.index) }));
  return { highs: tag(internal.highs, major.highs), lows: tag(internal.lows, major.lows) };
}

// ---- momentum continuation without a sweep -----------------------------------------------------------------
// A clear 4H trend, a 1H impulse that breaks a MEANINGFUL (external) swing, a controlled pullback, then the usual
// 15m retrace and confirmation. No sweep is required. All thresholds are experimental: see strategyConfig.js.
// Every rejection is counted in diag, so a backtest can show which gate removes how many candidates.
function momentumStory(closed1, closed4, ctx, zones, atr4, direction, diag, events = []) {
  const m = SETTINGS.momentum;
  const sign = isBuy(direction) ? 1 : -1;
  const rej = reason => { diag[reason] = (diag[reason] || 0) + 1; return null; };
  // Every H1 impulse candle is one unique candidate; events record how far it got (see backtest/funnel.js).
  const ev = (k, stage) => events.push({ id: `momentum:${direction}:${closed1[k].t ?? k}`, stage });
  const hour = closed1.at(-1).t ?? closed1.length - 1;
  const gateEv = stage => { events.push({ id: `gate:${direction}:${hour}`, stage, gate: true }); return rej(stage); };
  if (ctx.structure !== (isBuy(direction) ? 'bullish' : 'bearish') || !atr4) return gateEv('h4_structure');

  // 4H momentum. net: close-to-close move over h4NetWindow candles in 4H ATR(period). efficiency: net / path.
  const c4 = closed4, last4 = c4.length - 1;
  let netAtr = 0, eff = 0;
  if (c4.length > Math.max(m.h4NetWindow, m.h4EfficiencyWindow) + 1) {
    netAtr = sign * (c4[last4].close - c4[last4 - m.h4NetWindow].close) / atr4;
    const w = c4.slice(-(m.h4EfficiencyWindow + 1));
    const path = w.slice(1).reduce((a, x, i) => a + Math.abs(x.close - w[i].close), 0);
    eff = path ? sign * (w.at(-1).close - w[0].close) / path : 0;
  }
  const okNet = netAtr >= m.h4NetAtr, okEff = eff >= m.h4MinEfficiency;
  const gate = { net: okNet, efficiency: okEff, either: okNet || okEff, both: okNet && okEff, off: true }[m.h4Gate];
  if (!gate) return gateEv('h4_momentum');

  // No major opposing 4H zone immediately ahead (unbroken zones; tested ones count unless configured otherwise).
  const price = closed1.at(-1).close;
  let oppDist = Infinity;
  for (const z of zones) {
    if (z.type !== (isBuy(direction) ? 'supply' : 'demand')) continue;
    const d = sign * ((isBuy(direction) ? z.low : z.high) - price) / atr4;
    if (d > -0.25 && d < oppDist) oppDist = d;
  }
  if (oppDist < m.opposingZoneAtr) return gateEv('opposing_zone');

  const last = closed1.length - 1;
  const sw = findSwings(closed1, SETTINGS.swingHtf);
  let reason = 'no_impulse';
  for (let k = last - 2; k >= Math.max(30, last - m.recentH1); k--) {
    const d = closed1[k];
    const typical = median(closed1.slice(k - 20, k).map(body));
    const atrPre = m.atrExcludesImpulse ? calcATR(closed1.slice(0, k), m.atrPeriod) : calcATR(closed1, m.atrPeriod);
    const atrNow = calcATR(closed1, 14);
    if (!atrPre || !atrNow) continue;
    const impulse = (isBuy(direction) ? d.close > d.open : d.close < d.open) && body(d) >= typical * SETTINGS.displacementBody && d.high - d.low >= atrNow * SETTINGS.displacementRange;
    if (!impulse) continue;
    ev(k, 'impulse');

    // Structure break: a close beyond the last CONFIRMED opposing swing (external unless configured internal).
    const pool = m.bosSwing === 'external' ? majorSwings(closed1.slice(0, k + 1), atrPre) : sw;
    const width = m.bosSwing === 'external' ? m.majorSwingWidth : SETTINGS.swingHtf;
    const opp = (isBuy(direction) ? pool.highs : pool.lows).filter(x => x.index + width < k).at(-1);
    if (!opp) { reason = 'no_meaningful_swing'; ev(k, 'no_meaningful_swing'); continue; }
    const beyond = x => (isBuy(direction) ? x.close > opp.price : x.close < opp.price);
    if (m.requireFreshBreak !== false && closed1.slice(k - 6, k).some(beyond)) { reason = 'break_not_this_impulse'; ev(k, 'break_not_this_impulse'); continue; }
    if (!beyond(d) && !closed1.slice(k + 1, k + 3).some(beyond)) { reason = 'no_structure_break'; ev(k, 'no_structure_break'); continue; }

    const after = closed1.slice(k + 1);
    if (after.length < m.minPullbackCandles) { reason = 'no_pullback'; ev(k, 'no_pullback'); continue; }
    const ob = findOB(closed1, k, direction);
    if (!ob) { reason = 'no_order_block'; ev(k, 'no_order_block'); continue; }

    // Structural origin: the lowest low (highest high) from the last confirmed 1h swing low (high) before the impulse
    // up to the impulse. Closing beyond it ends the trend idea. This is NOT the order block boundary.
    const base = (isBuy(direction) ? sw.lows : sw.highs).filter(x => x.index + SETTINGS.swingHtf < k).at(-1);
    if (!base) { reason = 'no_structural_origin'; ev(k, 'no_structural_origin'); continue; }
    const seg = closed1.slice(base.index, k + 1);
    const origin = isBuy(direction) ? Math.min(...seg.map(x => x.low)) : Math.max(...seg.map(x => x.high));
    if (after.some(x => (isBuy(direction) ? x.close < origin : x.close > origin))) { reason = 'structure_invalidated'; ev(k, 'structure_invalidated'); continue; }
    if (after.some(x => (isBuy(direction) ? x.close < ob.low : x.close > ob.high))) { reason = 'order_block_failed'; ev(k, 'ob_failed'); continue; }

    const extreme = isBuy(direction) ? Math.max(...closed1.slice(k).map(x => x.high)) : Math.min(...closed1.slice(k).map(x => x.low));
    // Impulse leg for the extension and depth checks: from the extreme of the 6 candles before the impulse (and the
    // impulse candle itself) to the extreme reached since. It is shorter than the swing that holds the structure.
    const legSeg = closed1.slice(k - m.impulseLookback, k + 1);
    const legStart = isBuy(direction) ? Math.min(...legSeg.map(x => x.low)) : Math.max(...legSeg.map(x => x.high));
    const leg = sign * (extreme - legStart);
    if (leg <= 0) { reason = 'no_leg'; ev(k, 'no_leg'); continue; }
    const legAtr = leg / atrPre;
    if (m.maxLegAtr != null && legAtr > m.maxLegAtr) { reason = 'extended'; ev(k, 'extended'); continue; }
    const extremeAt = closed1.findIndex((x, i) => i >= k && (isBuy(direction) ? x.high === extreme : x.low === extreme));
    const pb = closed1.slice(extremeAt + 1);
    if (pb.length < m.minPullbackCandles) { reason = 'no_pullback'; ev(k, 'no_pullback_after_extreme'); continue; }
    const pullbackEnd = isBuy(direction) ? Math.min(...pb.map(x => x.low)) : Math.max(...pb.map(x => x.high));
    const depth = sign * (extreme - pullbackEnd) / leg;
    if (depth < m.minDepth) { reason = 'pullback_too_shallow'; ev(k, 'pullback_too_shallow'); continue; }
    if (depth > m.maxDepth) { reason = 'pullback_too_deep'; ev(k, 'pullback_too_deep'); continue; }
    // An opposing displacement during the pullback means it is not a controlled retracement.
    if (pb.some(x => (isBuy(direction) ? x.close < x.open : x.close > x.open) && body(x) >= typical * SETTINGS.displacementBody && x.high - x.low >= atrNow * SETTINGS.displacementRange)) { reason = 'uncontrolled_pullback'; ev(k, 'uncontrolled_pullback'); continue; }

    // Chop: trend efficiency of the candles BEFORE the impulse (or up to and including it, if configured).
    const win = m.atrExcludesImpulse ? closed1.slice(k - m.chopWindow, k) : closed1.slice(k - m.chopWindow + 1, k + 1);
    const path = win.slice(1).reduce((a, x, i) => a + Math.abs(x.close - win[i].close), 0);
    const chopEff = path ? sign * (win.at(-1).close - win[0].close) / path : 0;
    if (chopEff < m.minEfficiency) { reason = 'choppy'; ev(k, 'choppy'); continue; }

    const stopRef = m.stopMode === 'ob' ? (isBuy(direction) ? Math.min(ob.low, pullbackEnd) : Math.max(ob.high, pullbackEnd))
      : m.stopMode === 'pullback' ? pullbackEnd : origin;
    ev(k, 'story');
    return {
      type: 'momentum', sweepIndex: k, level: { price: opp.price, equal: false }, equal: false, h4Zone: null, displacement: k, shiftAt: k,
      shiftLevel: opp.price, ob, fvg: findFVG(closed1, k, direction), stopRef, origin, legStart, sweepExtreme: stopRef, sign, depth, legAtr,
      shallow: depth < m.shallowDepth, bosSwing: m.bosSwing, impulseStrength: body(d) / (typical || 1), h4NetAtr: netAtr, h4Efficiency: eff,
      oppZoneAtr: oppDist, chopEfficiency: chopEff, obBoundary: isBuy(direction) ? ob.low : ob.high,
    };
  }
  return rej(reason);
}

// A 100-point score for momentum setups. It grades the whole setup, not just which confirmations are present.
// A grade describes how completely the rules are met; it is not a probability and has not been validated.
function gradeMomentum(story, { bos, rejection, netRR, targetRatio }) {
  const m = SETTINGS.momentum, g = SETTINGS.momentumGrade;
  const parts = {};
  const [lo, hi] = m.preferredDepth;
  const strength = m.h4Gate === 'efficiency' ? story.h4Efficiency / (2 * m.h4MinEfficiency) : story.h4NetAtr / (2 * m.h4NetAtr);
  parts.h4Context = Math.round(8 + 6 * Math.max(0, Math.min(1, strength)) + (story.oppZoneAtr === Infinity || story.oppZoneAtr >= 4 ? 6 : story.oppZoneAtr >= 3 ? 4 : 2));
  parts.h1Structure = (story.bosSwing === 'external' ? 10 : 5) + (story.impulseStrength >= 3 ? 10 : story.impulseStrength >= 2 ? 7 : 4);
  parts.pullback = story.depth >= lo && story.depth <= hi ? 20 : story.depth < m.shallowDepth ? 6 : 12;
  parts.orderBlockFvg = 4 + (story.fvg ? 6 : 0);
  parts.m15Confirmation = bos ? 15 : rejection ? 8 : 0;
  parts.rewardAndRoom = (netRR >= 3 ? 10 : netRR >= 2.5 ? 8 : netRR >= 2 ? 6 : 3) + (targetRatio >= 1.25 ? 5 : 2);
  const max = { h4Context: 20, h1Structure: 20, pullback: 20, orderBlockFvg: 10, m15Confirmation: 15, rewardAndRoom: 15 };
  const score = Object.values(parts).reduce((a, b) => a + b, 0);
  const label = { h4Context: '4h context and momentum', h1Structure: '1h structure break and displacement', pullback: 'pullback quality', orderBlockFvg: 'order block and fair value gap', m15Confirmation: '15m confirmation', rewardAndRoom: 'reward and room to target' };
  const missing = Object.keys(max).filter(k => parts[k] < max[k]).map(k => `${label[k]} ${parts[k]}/${max[k]}`);
  return { score, parts, max, missing, grade: score >= g.aPlus ? 'A+' : score >= g.b ? 'B' : (g.c != null && score >= g.c ? 'C' : null) };
}

// Public entry. opts.config overrides thresholds for this call only (the backtester uses it); opts.symbol picks the
// trading costs ("XAU/USD", "EUR/USD").
function analyze(data, name = 'Market', now = new Date(), opts = {}) {
  const previous = SETTINGS;
  SETTINGS = resolve(opts.config);
  try { return analyzeCore(data, name, now, opts); } finally { SETTINGS = previous; }
}

const opportunityId = (direction, ob) => { const r = v => v.toFixed(v > 100 ? 2 : 5); return `${direction}:${r(ob.high)}:${r(ob.low)}`; };

function analyzeCore({ h4, h1, m15 }, name, now, opts) {
  const closed15 = trim(m15), closed1 = trim(h1), closed4 = trim(h4);
  const price = m15.at(-1).close;
  const atr = calcATR(closed15, 14), atr1 = calcATR(closed1, 14), atr4 = calcATR(closed4, 14);
  const checks = { bias: false, zone: false, sweep: false, confirm: false, rr: false };
  const diag = { momentum: {}, candidates: {}, events: [] };
  const count = (category, reason) => { const k = `${category}:${reason}`; diag.candidates[k] = (diag.candidates[k] || 0) + 1; };
  if (closed15.length < 60 || closed1.length < 40 || closed4.length < 30 || !atr || !atr1) {
    return { hasSetup: false, price, checks, diag, message: `${name}: not enough price history yet.` };
  }
  const none = (why, direction = null) => ({ hasSetup: false, price, checks, direction, diag, message: `No setup on ${name}. ${why}` });
  const costs = costsFor(SETTINGS, opts.symbol || name);

  // opts.ignoreClock is for analysis only (the backtest funnel counts setups that fall inside blocked windows).
  const clock = opts.ignoreClock ? null : blockedByClock(now);
  if (clock) return none(clock);

  // 1. H4 context: structure, location, zones.
  const ctx = h4Context(closed4, price);
  if (!ctx) return none('The 4h chart does not show enough swings to read the structure yet.');
  const zoneInfo = distinctZones(findZones(closed4)).map(z => ({ z, s: zoneState(closed4, z, 4) })).filter(x => x.s && !x.s.failed);
  const h4Zones = zoneInfo.filter(x => x.s.priorTests <= SETTINGS.maxPriorTests).map(x => x.z);
  const barrierZones = SETTINGS.momentum.opposingZoneIncludeTested ? zoneInfo.map(x => x.z) : h4Zones;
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
  // Is a sweep story present for each direction? Recorded even when the sweep category is not used.
  const sweepStories = { BUY: h1Story(closed1, ctx, h4Zones, atr1, 'BUY', diag.events), SELL: h1Story(closed1, ctx, h4Zones, atr1, 'SELL', diag.events) };
  const candidates = [];
  for (const o of options) {
    const st = sweepStories[o.direction];
    if (o.goodSide) { if (st) candidates.push([o, st]); } else sawLocationBlock = true;
    // Continuation without a sweep is its own category; it does not need the discount/premium rule.
    if (o.category === 'continuation' && (o.goodSide || SETTINGS.momentum.allowPremium)) {
      const ms = momentumStory(closed1, closed4, ctx, barrierZones, atr4, o.direction, diag.momentum, diag.events);
      if (ms) candidates.push([{ ...o, category: 'momentum' }, ms]);
    }
  }
  const results = [];
  for (const [o, story] of candidates) {
    const sign = isBuy(o.direction) ? 1 : -1;
    const stamp = closed1[story.sweepIndex]?.t ?? story.sweepIndex;
    const candId = o.category === 'momentum' ? `momentum:${o.direction}:${stamp}` : `sweep:${o.direction}:${stamp}:${story.level.price}`;
    const m15 = stage => diag.events.push({ id: candId, stage, category: o.category, direction: o.direction, m15: true });
    const count0 = count;
    const count1 = (category, reason) => { count0(category, reason); m15(reason); };
    const reject = (reason, state) => { count1(o.category, reason); if (state) sawStory = state; };
    sawStory = true;
    // A reversal must sit at an H4 zone. A reversal against a clear trend has no extra rule beyond that.
    if (SETTINGS.reversalRequiresH4Zone !== false && o.category === 'reversal' && !story.h4Zone) { count1('reversal', 'no_h4_zone'); continue; }
    checks.sweep = true;

    // 3. M15: retrace into the OB/FVG, then confirmation.
    const area = { high: story.ob.high, low: story.ob.low };
    const startH = Math.max(0, closed15.length - ((closed1.length - 1 - story.displacement) * 4 + 3));
    let tap = -1, visitEnd = -1;
    for (let i = closed15.length - 1; i >= startH; i--) {
      if (overlaps(closed15[i], area)) { if (visitEnd < 0) visitEnd = i; tap = i; } else if (visitEnd >= 0) break;
    }
    if (tap < 0) { count1(o.category, 'not_retraced'); continue; } // price has not come back yet (the latest visit counts)
    // Closes through the far side of the OB after the tap: the block failed.
    if (closed15.slice(tap).some(c => (isBuy(o.direction) ? c.close < area.low : c.close > area.high))) { count1(o.category, 'order_block_failed'); continue; }

    const swings15 = findSwings(closed15);
    const structure = liquidityLevels(swings15, isBuy(o.direction) ? 'SELL' : 'BUY', atr, SETTINGS.swing, tap + 1).at(-1);
    const bosIndex = structure ? closed15.findIndex((c, i) => i > tap && (isBuy(o.direction) ? c.close > structure.price : c.close < structure.price)) : -1;
    const bos = bosIndex > -1;
    const rejection = closed15.slice(tap, visitEnd + 4).some(c => wickShare(c, o.direction) >= SETTINGS.rejectionWick && (isBuy(o.direction) ? c.close > (c.high + c.low) / 2 : c.close < (c.high + c.low) / 2));
    // confirmMode (experiments only; default 'either' = current behaviour): 'either' BOS or rejection, 'bos' BOS only,
    // 'both' BOS and rejection, 'tap' a touch of the zone is enough (weakest).
    const mode = SETTINGS.confirmMode || 'either';
    const confirmed = mode === 'tap' ? true : mode === 'bos' ? bos : mode === 'both' ? bos && rejection : (bos || rejection);
    if (!confirmed) { count1(o.category, 'no_confirmation'); continue; } // touching the zone is not enough
    checks.confirm = true; m15('confirmed');

    const entry = bos ? structure.price : (isBuy(o.direction) ? area.high : area.low);
    const buffer = atr1 * SETTINGS.stopBufferAtr;
    // The stop is computed here (pure arithmetic, no decision) so that the geometry of every confirmed candidate can be
    // recorded for the candidate outcome study, including candidates rejected next for being too far or too wide.
    const extremeG = story.stopRef !== undefined ? story.stopRef : SETTINGS.sweepStopMode === 'ob' ? (isBuy(o.direction) ? area.low : area.high) : (isBuy(o.direction) ? Math.min(story.sweepExtreme, area.low) : Math.max(story.sweepExtreme, area.high));
    diag.events.push({ id: candId, stage: 'geometry', m15: true, category: o.category, direction: o.direction,
      geo: { entry, stop: extremeG - sign * buffer, price, atr15: atr, atr1h: atr1, confirmType: bos ? (rejection ? 'bos+rejection' : 'bos') : 'rejection', location: ctx.location, structure: ctx.structure, oppId: opportunityId(o.direction, story.ob) } });
    if (Math.abs(price - entry) > atr * SETTINGS.maxEntryAtr) { reject('too_far', 'far'); continue; }
    // Stop: momentum uses its structural invalidation point (see strategyConfig stopMode); the sweep categories
    // keep the original rule (beyond the sweep wick or the order block, whichever is farther).
    const extreme = story.stopRef !== undefined ? story.stopRef : SETTINGS.sweepStopMode === 'ob' ? (isBuy(o.direction) ? area.low : area.high) : (isBuy(o.direction) ? Math.min(story.sweepExtreme, area.low) : Math.max(story.sweepExtreme, area.high));
    const stopLoss = extreme - sign * buffer;
    const risk = sign * (entry - stopLoss);
    if (risk <= 0 || sign * (price - stopLoss) <= 0) { count1(o.category, 'stop_not_valid'); continue; }
    if (risk > atr1 * SETTINGS.maxRiskAtr1h) { reject('stop_too_wide', 'wide'); continue; }
    if (sign * (price - entry) >= risk) { count1(o.category, 'price_ran_away'); continue; }

    // 4. Target: the nearest REAL opposing liquidity on 1h/4h (an unbroken swing) or an unbroken opposing 1h zone.
    // No target, a target on the wrong side, or a non-finite price is never accepted.
    const ahead = [];
    for (const [candles, swings, tf] of [[closed1, findSwings(closed1, SETTINGS.swingHtf), '1h'], [closed4, ctx.swings, '4h']]) {
      for (const sw of (isBuy(o.direction) ? swings.highs : swings.lows)) {
        if (!candles.slice(sw.index + 1).some(c => (isBuy(o.direction) ? c.close > sw.price : c.close < sw.price))) ahead.push({ price: sw.price, source: `${tf} swing ${isBuy(o.direction) ? 'high' : 'low'}` });
      }
    }
    for (const z of findZones(closed1)) {
      if (z.type !== (isBuy(o.direction) ? 'supply' : 'demand')) continue;
      if (closed1.slice(z.formed + 1).some(c => (isBuy(o.direction) ? c.close > z.high : c.close < z.low))) continue;
      ahead.push({ price: isBuy(o.direction) ? z.low : z.high, source: `1h ${isBuy(o.direction) ? 'supply' : 'demand'} zone` });
    }
    const valid = ahead.filter(a => Number.isFinite(a.price) && sign * (a.price - entry) > 0);
    if (SETTINGS.requireTarget && !valid.length) { reject('no_target', 'notarget'); continue; }
    const targetPoint = valid.reduce((best, a) => (!best || Math.abs(a.price - entry) < Math.abs(best.price - entry) ? a : best), null);
    const nearest = targetPoint ? Math.abs(targetPoint.price - entry) : Infinity;
    const room = nearest / risk;
    if (room < SETTINGS.minRR) { reject('rr_too_low', 'rr'); continue; }
    checks.rr = true; m15('rr_ok');
    const ratio = room >= 3 ? '1:3' : '1:2';
    // Net reward to risk at the planned take profit, after spread, slippage and commission (costs are placeholders).
    const tpDistance = (ratio === '1:3' ? 3 : 2) * risk;
    const netRR = (tpDistance - costs.roundTrip) / (risk + costs.roundTrip);
    if (netRR < SETTINGS.minNetRR) { reject('net_rr_too_low', 'net'); continue; }
    if (o.category === 'momentum' && story.shallow && !bos) { reject('shallow_needs_bos', 'shallow'); continue; } // a shallow pullback needs structural confirmation

    // Grade. Sweep categories: A+ has everything, B is missing one thing, more is no trade (unchanged).
    // Momentum: a 100-point score over the whole setup.
    let missing, grade, score = null, scoreParts = null;
    if (o.category === 'momentum') {
      const gm = gradeMomentum(story, { bos, rejection, netRR, targetRatio: nearest / tpDistance });
      if (!gm.grade) { reject('score_too_low', 'score:' + gm.score); continue; }
      grade = gm.grade; missing = gm.missing; score = gm.score; scoreParts = { parts: gm.parts, max: gm.max };
    } else {
      missing = [
        !story.fvg && 'no fair value gap with the order block',
        !bos && 'no 15m break of structure (rejection only)',
        o.category === 'continuation' && !story.h4Zone && 'no 4h zone at the sweep',
        o.category === 'reversal' && 'reversal against the 4h structure (unproven, needs backtesting)',
      ].filter(Boolean);
      if (missing.length > SETTINGS.maxMissing) { reject('too_much_missing', 'missing:' + missing.join(' and ')); continue; }
      grade = missing.length >= 2 ? 'C' : missing.length ? 'B' : 'A+';   // C = two soft items missing: allowed, low confidence
    }

    const checklist = [
      ['4h structure and location read', true],
      o.category === 'momentum' ? ['4h trend with momentum and no opposing 4h zone close ahead', true] : [`${o.direction === 'BUY' ? 'Buying in discount' : 'Selling in premium'} of the 4h range`, true],
      o.category === 'momentum' ? ['Impulse not extended, pullback controlled, structure intact (not chasing)', true] : ['1h liquidity sweep at a meaningful level', true],
      ['1h displacement candle', true],
      [o.category === 'reversal' ? '1h change of character' : (o.category === 'momentum' && story.bosSwing === 'external' ? '1h break of a major (external) swing' : '1h break of structure'), true],
      ['Order block identified', true],
      ['Fair value gap with the move', !!story.fvg],
      ['15m retrace into the zone', true],
      ['15m confirmation (BOS or rejection)', true],
      ['Stop beyond structural invalidation', true],
      ['Real target ahead, reward to risk 1:2 or better, and net of costs', true],
    ];
    const tags = [
      ...(o.category === 'momentum' ? ['no_sweep'] : ['h1_sweep', isBuy(o.direction) ? 'liq_sweep_ssl' : 'liq_sweep_bsl']), 'displacement', o.category === 'reversal' ? 'choch' : 'bos_h1', 'ob',
      story.fvg && 'fvg', story.h4Zone && 'h4_zone', bos && 'bos_15m', rejection && 'rejection', o.category, grade === 'A+' && 'a_plus',
    ].filter(Boolean);
    const zoneType = isBuy(o.direction) ? 'demand' : 'supply';
    const high = Math.max(area.high, story.fvg ? story.fvg.high : -Infinity), low = Math.min(area.low, story.fvg ? story.fvg.low : Infinity);
    const target = n => entry + sign * risk * n;
    const unproven = o.category !== 'continuation';
    m15('qualified');
    results.push({
      hasSetup: true, price, checks, direction: o.direction, category: o.category, unproven, grade, confidence: grade === 'A+' ? 80 : grade === 'C' ? 40 : 55, missing, checklist,
      score, scoreParts,
      entry, stopLoss, target1R: target(1), target2R: target(2), target3R: target(3), ratio,
      target: { price: targetPoint ? targetPoint.price : null, source: targetPoint ? targetPoint.source : null },
      netRR: Math.round(netRR * 100) / 100, costs,
      zoneKind: 'respected', zoneType, zoneTf: '1h', zoneHigh: high, zoneLow: low, fresh: true,
      liquidity: { price: story.level.price, kind: o.category === 'momentum' ? 'no sweep: impulse broke 1h structure' : story.equal ? (isBuy(o.direction) ? 'equal lows' : 'equal highs') : (isBuy(o.direction) ? 'swing low' : 'swing high'), minutesAgo: (closed1.length - story.sweepIndex) * 60 },
      confirmation: bos ? `15m break of structure at ${fmt(structure.price)}` : 'rejection candle at the order block',
      biasText: `4h ${ctx.structure} (${ctx.location} of the range ${fmt(ctx.rangeLow)} to ${fmt(ctx.rangeHigh)})${o.category === 'reversal' ? ', trading a reversal' : o.category === 'momentum' ? ', momentum continuation without a sweep' : ''}`,
      tags,
      strategiesUsed: [o.category === 'momentum' ? 'Momentum continuation (no sweep)' : 'H1 liquidity sweep', 'H1 displacement', o.category === 'reversal' ? 'H1 change of character' : 'H1 break of structure', `Order block (1h)`, story.fvg && 'Fair value gap', story.h4Zone && 'H4 supply/demand zone', bos && 'Break of structure (15m)', rejection && 'Rejection candle (15m)'].filter(Boolean),
      invalidAt: o.category === 'momentum' ? story.origin : (isBuy(o.direction) ? area.low : area.high),
      obBoundary: isBuy(o.direction) ? area.low : area.high,
      opportunityId: opportunityId(o.direction, story.ob),
      // Facts known at signal time, for the entry-by-entry audit (nothing here is used to decide anything).
      audit: {
        candidateId: candId, atr15: atr, atr1h: atr1, atr4h: atr4, riskPrice: risk, riskAtr1h: risk / atr1, riskAtr15: risk / atr,
        structureDistAtr15: structure ? sign * (structure.price - entry) / atr : null, // how far the unbroken 15m structure level is beyond the entry
        obHeightAtr15: (area.high - area.low) / atr, entryToSweepExtremeAtr15: Math.abs(entry - story.sweepExtreme) / atr,
        priceVsEntryAtr15: sign * (price - entry) / atr, confirmType: bos ? (rejection ? 'bos+rejection' : 'bos') : 'rejection',
        tapAgeBars15: closed15.length - 1 - tap, bosAgeBars15: bos ? closed15.length - 1 - bosIndex : null,
        storyAgeH1: closed1.length - 1 - story.sweepIndex, structure: ctx.structure, location: ctx.location,
        h4Efficiency: story.h4Efficiency ?? null, h4NetAtr: story.h4NetAtr ?? null, depth: story.depth ?? null, legAtr: story.legAtr ?? null,
        missing, targetSource: targetPoint ? targetPoint.source : null, targetRoomR: room,
      },
      _signals: { sweep: !!sweepStories[o.direction], fvg: !!story.fvg, bos_h1: o.category !== 'reversal', choch: o.category === 'reversal', bos_15m: bos, rejection, h4_zone: !!story.h4Zone, bosSwing: story.bosSwing || 'internal' },
    });
  }

  if (results.length) {
    // One opportunity, one trade: the first qualifying category (in the original order) is primary. The others are
    // kept as information about overlapping signals, and are never executed separately.
    const [primary, ...others] = results;
    const same = others.filter(r => r.direction === primary.direction);
    primary.signals = { ...primary._signals, primary: primary.category, others: same.map(r => ({ category: r.category, grade: r.grade, score: r.score })), conflicting: others.filter(r => r.direction !== primary.direction).map(r => ({ category: r.category, direction: r.direction, grade: r.grade })) };
    delete primary._signals;
    primary.diag = diag;
    return primary;
  }

  if (typeof sawStory === 'string') {
    if (sawStory === 'far') return none('A setup formed, but price has already moved too far from the entry.');
    if (sawStory === 'wide') return none('A setup formed, but the stop would be too wide, so I am skipping it.');
    if (sawStory === 'notarget') return none('A setup formed, but I cannot find a real opposing liquidity target ahead, so I will not suggest it.');
    if (sawStory === 'net') return none('A setup formed, but after spread, slippage and commission the reward to risk is below my minimum.');
    if (sawStory === 'shallow') return none('A momentum pullback formed but it is shallow and has no 15m break of structure yet, so I am not forcing it.');
    if (sawStory.startsWith('score:')) return none(`A momentum setup formed but it scored only ${sawStory.slice(6)} out of 100, below my minimum.`);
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
  return analyze({ h4, h1, m15 }, name, new Date(), { symbol });
}

module.exports = { evaluateStrategies, analyze, blockedByClock, findSwings, findBOS, findTrendline, findZones, majorSwings, classifySwings };
