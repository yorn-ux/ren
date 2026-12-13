// Ren's one strategy, on closed 1h candles. A setup needs all four to agree:
//   1. BOS        the latest break of structure
//   2. Trendline  higher lows (buy) or lower highs (sell) still holding
//   3. Zone       supply/demand zone respected, or failed and retested
//   4. Sweep      liquidity taken beyond a swing point, then rejected
const { getCandles, calcATR } = require('./indicators');

const SETTINGS = {
  swing: 3,           // candles each side that make a swing high or low
  bosRecent: 40,      // a BOS older than this many candles no longer counts
  signalRecent: 8,    // zone reaction must be within the last N candles
  sweepRecent: 12,    // sweep must be within the last N candles
  maxEntryAtr: 1.0,   // price may be at most this many ATRs from entry
  stopBufferAtr: 0.1, // room beyond the zone for the stop
};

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
function findBOS(candles, swings, n = SETTINGS.swing) {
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
  return event && candles.length - 1 - event.index < SETTINGS.bosRecent ? event : null;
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

// For each zone: was it respected (bounced from), or failed (closed through,
// then retested from the other side)?
function findZoneSignals(candles) {
  const signals = [];
  const first = candles.length - SETTINGS.signalRecent;

  for (const zone of findZones(candles)) {
    const demand = zone.type === 'demand';
    let brokenAt = -1, voided = false, signal = null;

    for (let i = zone.formed + 1; i < candles.length; i++) {
      const c = candles[i];
      if (brokenAt < 0) {
        if (demand ? c.close < zone.low : c.close > zone.high) { brokenAt = i; signal = null; continue; }
        const touched = demand ? c.low <= zone.high && c.close > zone.high : c.high >= zone.low && c.close < zone.low;
        if (touched && i >= first) signal = { kind: 'respected', direction: demand ? 'BUY' : 'SELL', index: i };
      } else {
        // Closing back across the whole zone cancels the failure.
        if (demand ? c.close > zone.high : c.close < zone.low) { voided = true; break; }
        const retest = demand ? c.high >= zone.low && c.close < zone.low : c.low <= zone.high && c.close > zone.high;
        if (retest && i >= first) signal = { kind: 'failed', direction: demand ? 'SELL' : 'BUY', index: i };
      }
    }
    if (signal && !voided) signals.push({ ...signal, zone });
  }
  return signals.sort((a, b) => b.index - a.index || b.zone.formed - a.zone.formed);
}

function findSweep(candles, swings, direction, n = SETTINGS.swing) {
  for (let i = candles.length - 1; i >= Math.max(0, candles.length - SETTINGS.sweepRecent); i--) {
    const level = (isBuy(direction) ? swings.lows : swings.highs).filter(s => s.index + n < i).at(-1);
    if (!level) continue;
    const c = candles[i];
    const swept = isBuy(direction)
      ? c.low < level.price && c.close > level.price
      : c.high > level.price && c.close < level.price;
    if (swept) return { level: level.price, index: i };
  }
  return null;
}

// candles are oldest first. The last one is still forming: it gives the current
// price but is never used to confirm a pattern.
function analyze(candles, name = 'Market') {
  const closed = candles.slice(0, -1);
  const price = candles.at(-1).close;
  const atr = calcATR(closed, 14);
  if (closed.length < 60 || !atr) return { hasSetup: false, price, checks: {}, message: `${name}: not enough price history yet.` };

  const swings = findSwings(closed);
  const bos = findBOS(closed, swings);
  const direction = bos?.direction || null;
  const trendline = direction && findTrendline(closed, swings, direction);
  const signal = direction && findZoneSignals(closed).find(s => s.direction === direction);
  const sweep = direction && findSweep(closed, swings, direction);
  const checks = { bos: !!bos, trendline: !!trendline, zone: !!signal, sweep: !!sweep };

  const none = why => ({ hasSetup: false, price, checks, direction, message: `No setup on ${name}. ${why}` });
  if (!bos) return none('There is no recent break of structure.');

  const missing = [
    !trendline && 'a holding trendline',
    !signal && 'a supply or demand zone reaction',
    !sweep && 'a liquidity sweep',
  ].filter(Boolean);
  if (missing.length) return none(`Structure points to a ${direction.toLowerCase()}, but I am still waiting for ${missing.join(' and ')}.`);

  const entry = closed[signal.index].close;
  const buffer = atr * SETTINGS.stopBufferAtr;
  const stopLoss = isBuy(direction) ? signal.zone.low - buffer : signal.zone.high + buffer;
  const risk = isBuy(direction) ? entry - stopLoss : stopLoss - entry;
  if (risk <= 0) return none('The zone is no longer valid.');

  const sign = isBuy(direction) ? 1 : -1;
  const target2R = entry + sign * risk * 2;
  const target3R = entry + sign * risk * 3;

  const stopped = isBuy(direction) ? price <= stopLoss : price >= stopLoss;
  const gone = sign * (price - entry) >= risk * 2 * 0.4;
  if (stopped || gone || Math.abs(price - entry) > atr * SETTINGS.maxEntryAtr) return none('The entry has already passed.');

  // An opposing, unbroken zone before the 1:3 target keeps the target at 1:2.
  const blocked = findZones(closed).some(z => {
    if (z.type !== (isBuy(direction) ? 'supply' : 'demand')) return false;
    if (closed.slice(z.formed + 1).some(c => (isBuy(direction) ? c.close > z.high : c.close < z.low))) return false;
    const edge = isBuy(direction) ? z.low : z.high;
    return sign * (edge - entry) > 0 && sign * (target3R - edge) > 0;
  });

  return {
    hasSetup: true, price, checks, direction, entry, stopLoss, target2R, target3R,
    ratio: blocked ? '1:2' : '1:3',
    zoneKind: signal.kind,
    zoneType: signal.zone.type,
    strategiesUsed: ['Break of structure', 'Trendline', `${signal.zone.type === 'demand' ? 'Demand' : 'Supply'} zone ${signal.kind}`, 'Liquidity sweep'],
  };
}

async function evaluateStrategies(symbol, name = symbol) {
  return analyze(await getCandles(symbol, '1h', 200), name);
}

module.exports = { evaluateStrategies, analyze, findSwings, findBOS, findTrendline, findZones, findZoneSignals, findSweep };
