// Forex/commodities (Twelve Data sourced) trade Sunday 5pm EST to Friday 5pm EST.
// Crypto (Binance sourced) trades 24/7, so it's never blocked here.
const { isBinanceSupported } = require('./binanceSource');

function isForexMarketOpen(at = new Date()) {
  // Forex closes/opens at 17:00 New York time. Intl applies EST/EDT automatically,
  // avoiding the one-hour seasonal error caused by a fixed UTC-5 offset.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  const day = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[p.weekday];
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  if (day === 6) return false;
  if (day === 0 && minutes < 17 * 60) return false;
  if (day === 5 && minutes >= 17 * 60) return false;
  return true;
}

// US stock market: Monday to Friday, 9:30 to 16:00 New York time (DST handled). Holidays are not listed.
function isUsStockMarketOpen(at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  return !['Sat', 'Sun'].includes(p.weekday) && minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

// Nasdaq index quotes run almost around the clock: Sunday 18:00 to Friday 17:00 New York time,
// with a break from 17:00 to 18:00 each day. brain.js also refuses old candles, which covers holidays.
function isIndexMarketOpen(at = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(at));
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' }).format(at);
  if (day === 'Sat') return false;
  if (day === 'Sun') return hour >= 18;
  if (day === 'Fri') return hour < 17;
  return hour !== 17;
}

function isMarketOpenFor(symbol) {
  if (isBinanceSupported(symbol)) return true; // crypto: always open
  if (String(symbol).toUpperCase() === 'US100') return isIndexMarketOpen();
  return isForexMarketOpen(); // forex/gold: subject to weekend closure
}

// Twelve Data sends filler candles during the weekend closure. The backtest drops them, so live must too.
function tradingCandles(symbol, candles) {
  if (isBinanceSupported(symbol) || String(symbol).toUpperCase() === 'US100') return candles;
  return candles.filter(c => isForexMarketOpen(new Date((c.time ?? c.t) * 1000)));
}

module.exports = { tradingCandles, isMarketOpenFor, isForexMarketOpen, isUsStockMarketOpen, isIndexMarketOpen };
