require('dotenv').config();
const { waitForSlot } = require('./rateLimiter');
const { isBinanceSupported, getBinanceCandles } = require('./binanceSource');

async function getHistory(pair = 'XAU/USD', interval = '1h', outputsize = 200) {
  if (isBinanceSupported(pair)) {
    const candles = await getBinanceCandles(pair, interval, outputsize);
    return candles.map(c => c.close);
  }

  await waitForSlot();
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(pair)}&interval=${interval}&outputsize=${outputsize}&apikey=${process.env.TWELVEDATA_API_KEY}`;
  const response = await fetch(url);
  const data = await response.json();
  if (data.status === 'error') throw new Error(data.message);
  return data.values.map(v => parseFloat(v.close)).reverse();
}

async function getCandles(pair = 'XAU/USD', interval = '1h', outputsize = 200) {
  if (isBinanceSupported(pair)) {
    return await getBinanceCandles(pair, interval, outputsize);
  }

  await waitForSlot();
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(pair)}&interval=${interval}&outputsize=${outputsize}&apikey=${process.env.TWELVEDATA_API_KEY}`;
  const response = await fetch(url);
  const data = await response.json();
  if (data.status === 'error') throw new Error(data.message);
  return data.values.map(v => ({
    high: parseFloat(v.high),
    low: parseFloat(v.low),
    close: parseFloat(v.close),
    open: parseFloat(v.open),
    volume: v.volume ? parseFloat(v.volume) : 0,
  })).reverse();
}

function calcSMA(closes, period) {
  if (!closes || closes.length < period) return null;
  const slice = closes.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function calcRSI(closes, period = 14) {
  if (!closes || closes.length < period + 1) return null;

  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff; else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - (100 / (1 + rs));
}

function calcATR(candles, period = 14) {
  if (!candles || candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const high = candles[i].high;
    const low = candles[i].low;
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      high - low,
      Math.abs(high - prevClose),
      Math.abs(low - prevClose)
    );
    trs.push(tr);
  }
  if (trs.length < period) return null;
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

function calcADX(candles, period = 14) {
  if (!candles || candles.length < period * 2) return null;
  const plusDM = [];
  const minusDM = [];
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
    const high = candles[i].high;
    const low = candles[i].low;
    const prevClose = candles[i - 1].close;
    trs.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  if (trs.length < period) return null;

  const smooth = (arr) => {
    let val = arr.slice(0, period).reduce((a, b) => a + b, 0);
    const out = [val];
    for (let i = period; i < arr.length; i++) {
      val = val - (val / period) + arr[i];
      out.push(val);
    }
    return out;
  };

  const trSmooth = smooth(trs);
  const plusSmooth = smooth(plusDM);
  const minusSmooth = smooth(minusDM);
  const dx = [];
  for (let i = 0; i < trSmooth.length; i++) {
    const tr = trSmooth[i] || 1e-9;
    const plusDI = 100 * (plusSmooth[i] / tr);
    const minusDI = 100 * (minusSmooth[i] / tr);
    const denom = plusDI + minusDI || 1e-9;
    dx.push(100 * Math.abs(plusDI - minusDI) / denom);
  }
  if (dx.length < period) return null;
  let adx = dx.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dx.length; i++) {
    adx = (adx * (period - 1) + dx[i]) / period;
  }
  return adx;
}

function classifyRegime(adx, sma20, sma50) {
  if (adx == null || sma20 == null || sma50 == null) return 'unknown';
  const slope = Math.abs(sma20 - sma50) / ((sma20 + sma50) / 2 || 1);
  if (adx >= 20 || slope >= 0.0015) return 'trend';
  return 'range';
}

async function getIndicators(pair = 'XAU/USD') {
  const candles = await getCandles(pair, '1h', 200);
  if (!candles || candles.length === 0) throw new Error(`No candle data for ${pair}`);
  const closes = candles.map(c => c.close);
  const currentPrice = closes[closes.length - 1];
  const sma20 = calcSMA(closes, 20);
  const sma50 = calcSMA(closes, 50);
  const rsi14 = calcRSI(closes, 14);
  const atr14 = calcATR(candles, 14);
  const adx14 = calcADX(candles, 14);
  const regime = classifyRegime(adx14, sma20, sma50);

  let htf = { trend: null, aligned: null };
  try {
    const htfCandles = await getCandles(pair, '4h', 120);
    const htfCloses = htfCandles.map(c => c.close);
    const htfPrice = htfCloses[htfCloses.length - 1];
    const htfSma20 = calcSMA(htfCloses, 20);
    const htfSma50 = calcSMA(htfCloses, 50);
    if (htfSma20 != null && htfSma50 != null) {
      if (htfPrice > htfSma20 && htfSma20 > htfSma50) htf.trend = 'BUY';
      else if (htfPrice < htfSma20 && htfSma20 < htfSma50) htf.trend = 'SELL';
      else htf.trend = 'NEUTRAL';
    }
  } catch (e) {
    htf = { trend: null, aligned: null, error: e.message };
  }

  return {
    price: currentPrice,
    sma20,
    sma50,
    rsi14,
    atr14,
    adx14,
    regime,
    htf,
  };
}

module.exports = { getIndicators, getCandles, getHistory, calcSMA, calcRSI, calcATR, calcADX };
