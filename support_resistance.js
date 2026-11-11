const { getCandles } = require('./indicators');

const INSTRUMENT_SR = {
  'XAU/USD': { lookback: 4, atrMult: 0.35, fallbackPct: 0.25 },
  'GBP/USD': { lookback: 3, atrMult: 0.30, fallbackPct: 0.12 },
};

function getSrParams(symbol) {
  return INSTRUMENT_SR[symbol] || { lookback: 3, atrMult: 0.3, fallbackPct: 0.2 };
}

function calcATR(candles, period = 14) {
  if (!candles || candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const high = candles[i].high;
    const low = candles[i].low;
    const prevClose = candles[i - 1].close;
    trs.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  if (trs.length < period) return null;
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) atr = (atr * (period - 1) + trs[i]) / period;
  return atr;
}

// Find swing highs and lows (local peaks/troughs)
function findSwingPoints(candles, lookback = 3) {
  const highs = [];
  const lows = [];

  for (let i = lookback; i < candles.length - lookback; i++) {
    const current = candles[i];
    const before = candles.slice(i - lookback, i);
    const after = candles.slice(i + 1, i + 1 + lookback);

    const isSwingHigh = before.every(c => c.high <= current.high) && after.every(c => c.high <= current.high);
    const isSwingLow = before.every(c => c.low >= current.low) && after.every(c => c.low >= current.low);

    if (isSwingHigh) highs.push(current.high);
    if (isSwingLow) lows.push(current.low);
  }

  return { highs, lows };
}

// Group nearby price levels together (ATR- or instrument-scaled tolerance)
function clusterLevels(levels, toleranceAbs) {
  if (levels.length === 0) return [];

  const sorted = [...levels].sort((a, b) => a - b);
  const clusters = [];
  let currentCluster = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const avg = currentCluster.reduce((a, b) => a + b, 0) / currentCluster.length;
    if (Math.abs(sorted[i] - avg) <= toleranceAbs) {
      currentCluster.push(sorted[i]);
    } else {
      clusters.push(currentCluster);
      currentCluster = [sorted[i]];
    }
  }
  clusters.push(currentCluster);

  return clusters
    .map(cluster => ({
      level: cluster.reduce((a, b) => a + b, 0) / cluster.length,
      touches: cluster.length,
    }))
    .filter(c => c.touches >= 2)
    .sort((a, b) => b.touches - a.touches);
}

async function getSupportResistance(symbol) {
  const params = getSrParams(symbol);
  const candles = await getCandles(symbol, '1h', 200);
  const currentPrice = candles[candles.length - 1].close;
  const atr14 = calcATR(candles, 14);
  const toleranceAbs = atr14 != null ? atr14 * params.atrMult : currentPrice * (params.fallbackPct / 100);

  const { highs, lows } = findSwingPoints(candles, params.lookback);
  const resistanceLevels = clusterLevels(highs, toleranceAbs);
  const supportLevels = clusterLevels(lows, toleranceAbs);

  const nearestResistance = resistanceLevels
    .filter(r => r.level > currentPrice)
    .sort((a, b) => a.level - b.level)[0];

  const nearestSupport = supportLevels
    .filter(s => s.level < currentPrice)
    .sort((a, b) => b.level - a.level)[0];

  return {
    currentPrice,
    atr14,
    toleranceAbs,
    params,
    nearestResistance: nearestResistance || null,
    nearestSupport: nearestSupport || null,
    allResistanceLevels: resistanceLevels.slice(0, 3),
    allSupportLevels: supportLevels.slice(0, 3),
  };
}

module.exports = { getSupportResistance, getSrParams };
