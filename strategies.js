// Ren's one strategy, on closed candles of three charts only:
//   4h   bias         the latest break of structure sets the direction
//   1h   structure    a break of structure the same way, with a trendline still holding
//   15m  entry        a supply/demand zone respected (or failed and retested),
//                     with a liquidity sweep, and the entry taken at that zone
// The stop sits just beyond the reaction candle and the sweep, never beyond a
// wide zone, and a setup whose stop would be bigger than maxRiskAtr is skipped.
const { getCandles, calcATR } = require('./indicators');

const SETTINGS = {
  swing: 3,           // candles each side that make a swing high or low
  bosRecent: 40,      // a BOS older than this many candles no longer counts
  signalRecent: 8,    // zone reaction must be within the last N candles
  sweepRecent: 12,    // sweep must be within the last N candles
  maxEntryAtr: 1.0,   // price may be at most this many 15m ATRs from entry
  stopBufferAtr: 0.1, // room beyond the reaction/sweep extreme for the stop
  maxRiskAtr: 1.5,    // the stop may be at most this many 15m ATRs away
  zoneEntryAtr: 0.5,  // entry must be within this many ATRs of the zone
  htfBosRecent: 60,   // a 4h or 1h BOS older than this many candles is stale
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

const trim = c => c.slice(0, -1); // drop the forming candle

// m15 is oldest first; its last candle is still forming: it gives the current
// price but is never used to confirm a pattern. h4 and h1 may be passed with
// or without their forming candle; it is dropped here.
function analyze({ h4, h1, m15 }, name = 'Market') {
  const closed15 = trim(m15);
  const price = m15.at(-1).close;
  const atr = calcATR(closed15, 14);
  const closed4 = trim(h4), closed1 = trim(h1);
  const checks = { bias: false, bos: false, trendline: false, zone: false, sweep: false };
  if (closed15.length < 60 || closed1.length < 40 || closed4.length < 30 || !atr) {
    return { hasSetup: false, price, checks, message: `${name}: not enough price history yet.` };
  }
  const none = (why, direction = null) => ({ hasSetup: false, price, checks, direction, message: `No setup on ${name}. ${why}` });

  // 4h bias
  const bias = findBOS(closed4, findSwings(closed4), SETTINGS.swing, SETTINGS.htfBosRecent);
  if (!bias) return none('The 4h chart shows no recent break of structure.');
  const direction = bias.direction;
  checks.bias = true;
  const word = direction.toLowerCase();

  // 1h structure
  const swings1 = findSwings(closed1);
  const bos = findBOS(closed1, swings1, SETTINGS.swing, SETTINGS.htfBosRecent);
  checks.bos = !!bos && bos.direction === direction;
  const trendline = checks.bos && findTrendline(closed1, swings1, direction);
  checks.trendline = !!trendline;
  if (!checks.bos) return none(`The 4h points to a ${word}, but the 1h structure does not agree yet.`, direction);

  // 15m entry
  const swings15 = findSwings(closed15);
  const signal = findZoneSignals(closed15).find(s => s.direction === direction);
  const sweep = findSweep(closed15, swings15, direction);
  checks.zone = !!signal;
  checks.sweep = !!sweep;

  const missing = [
    !trendline && 'a holding 1h trendline',
    !signal && 'a 15m supply or demand zone reaction',
    !sweep && 'a 15m liquidity sweep',
  ].filter(Boolean);
  if (missing.length) return none(`Bias and structure point to a ${word}, but I am still waiting for ${missing.join(' and ')}.`, direction);

  const sign = isBuy(direction) ? 1 : -1;
  const reaction = closed15[signal.index];
  const sweepCandle = closed15[sweep.index];
  const entry = reaction.close;

  // Entry only at the zone: close to its edge, not far from it.
  const zoneGap = signal.zone.high < entry ? entry - signal.zone.high : signal.zone.low > entry ? signal.zone.low - entry : 0;
  if (zoneGap > atr * SETTINGS.zoneEntryAtr) return none('Price has already left the zone.', direction);

  // Tight stop: beyond the reaction candle and the sweep extreme.
  const buffer = atr * SETTINGS.stopBufferAtr;
  const extreme = isBuy(direction)
    ? Math.min(reaction.low, sweepCandle.low)
    : Math.max(reaction.high, sweepCandle.high);
  const stopLoss = extreme - sign * buffer;
  const risk = sign * (entry - stopLoss);
  if (risk <= 0) return none('The zone is no longer valid.', direction);
  if (risk > atr * SETTINGS.maxRiskAtr) return none(`The stop would be too wide (${(risk / atr).toFixed(1)} ATR on the 15m), so I am skipping it.`, direction);

  const target2R = entry + sign * risk * 2;
  const target3R = entry + sign * risk * 3;

  const stopped = sign * (price - stopLoss) <= 0;
  const gone = sign * (price - entry) >= risk * 2 * 0.4;
  if (stopped || gone || Math.abs(price - entry) > atr * SETTINGS.maxEntryAtr) return none('The entry has already passed.', direction);

  // An opposing, unbroken 15m zone before the 1:3 target keeps the target at 1:2.
  const blocked = findZones(closed15).some(z => {
    if (z.type !== (isBuy(direction) ? 'supply' : 'demand')) return false;
    if (closed15.slice(z.formed + 1).some(c => (isBuy(direction) ? c.close > z.high : c.close < z.low))) return false;
    const edge = isBuy(direction) ? z.low : z.high;
    return sign * (edge - entry) > 0 && sign * (target3R - edge) > 0;
  });

  return {
    hasSetup: true, price, checks, direction, entry, stopLoss, target2R, target3R,
    ratio: blocked ? '1:2' : '1:3',
    zoneKind: signal.kind,
    zoneType: signal.zone.type,
    strategiesUsed: ['4h bias', 'Break of structure (1h)', 'Trendline (1h)', `${signal.zone.type === 'demand' ? 'Demand' : 'Supply'} zone ${signal.kind} (15m)`, 'Liquidity sweep (15m)'],
  };
}

async function evaluateStrategies(symbol, name = symbol) {
  const [h4, h1, m15] = await Promise.all([
    getCandles(symbol, '4h', 120),
    getCandles(symbol, '1h', 200),
    getCandles(symbol, '15m', 300),
  ]);
  return analyze({ h4, h1, m15 }, name);
}

module.exports = { evaluateStrategies, analyze, findSwings, findBOS, findTrendline, findZones, findZoneSignals, findSweep };
