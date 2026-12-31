require('dotenv').config();
const { waitForSlot } = require('./rateLimiter');
const { isBinanceSupported, getBinanceCandles } = require('./binanceSource');
const { isDerivSupported, getDerivCandles } = require('./derivSource');

// Ren reads five charts: 5m, 15m, 1h, 4h and daily. Candles are cached so the free
// Twelve Data allowance (800 calls a day) lasts.
const TIMEFRAMES = ['5m', '15m', '1h', '4h', '1d'];
const TTL_MS = { '5m': 4 * 60 * 1000, '1d': 6 * 60 * 60 * 1000, '15m': 4 * 60 * 1000, '1h': 4 * 60 * 1000, '4h': 2 * 60 * 60 * 1000 };
const cache = new Map();

// A dropped connection (ECONNRESET, timeout, wifi blip) is usually gone a moment later,
// so retry network failures twice before giving up. Real API errors are not retried.
async function withRetry(job) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await job(); } catch (e) {
      last = e;
      if (!(e instanceof TypeError) && !/ECONNRESET|ETIMEDOUT|timeout|fetch failed/i.test(String(e.message))) throw e;
      await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw new Error(`Could not reach the price service (${last.cause?.code || last.message}). Check your internet and try again.`);
}

async function fetchCandles(pair, interval, outputsize) {
  if (isBinanceSupported(pair)) return await getBinanceCandles(pair, interval, outputsize);

  if (isDerivSupported(pair)) return await getDerivCandles(pair, interval, outputsize);

  await waitForSlot();
  const apiInterval = { '5m': '5min', '15m': '15min', '1h': '1h', '4h': '4h', '1d': '1day' }[interval];
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(pair)}&interval=${apiInterval}&outputsize=${outputsize}&timezone=UTC&apikey=${process.env.TWELVEDATA_API_KEY}`;
  const response = await fetch(url);
  const data = await response.json();
  if (data.status === 'error') throw new Error(data.message);
  return data.values.map(v => ({
    time: Math.floor(Date.parse(`${v.datetime.length === 10 ? `${v.datetime}T00:00:00` : v.datetime.replace(' ', 'T')}Z`) / 1000),
    open: parseFloat(v.open),
    high: parseFloat(v.high),
    low: parseFloat(v.low),
    close: parseFloat(v.close),
    volume: v.volume ? parseFloat(v.volume) : 0,
  })).reverse();
}

async function getCandles(pair = 'XAU/USD', interval = '15m', outputsize = 200) {
  if (!TIMEFRAMES.includes(interval)) throw new Error(`Ren only uses ${TIMEFRAMES.join(', ')} charts, not ${interval}`);
  const key = `${pair}|${interval}`;
  const hit = cache.get(key);
  // An hourly copy fetched before the hour turned still has the last candle half-built, so fetch again.
  const sameHour = interval !== '1h' || (hit && Math.floor(hit.at / 3600000) === Math.floor(Date.now() / 3600000));
  if (hit && sameHour && hit.size >= outputsize && Date.now() - hit.at < TTL_MS[interval]) return hit.candles.slice(-outputsize);

  const candles = await withRetry(() => fetchCandles(pair, interval, outputsize));
  if (!candles.length) throw new Error(`No candle data for ${pair}`);
  cache.set(key, { at: Date.now(), size: outputsize, candles });
  return candles;
}

// Latest price: the close of the forming 15m candle.
async function getPrice(pair) {
  const candles = await getCandles(pair, '15m', 300);
  return candles.at(-1).close;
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

module.exports = { getCandles, getPrice, calcATR, TIMEFRAMES };
