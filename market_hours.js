// Shared market-status API. Forex session boundaries come from marketHours.js so DST is consistent everywhere.
const { isForexMarketOpen, isUsStockMarketOpen, isIndexMarketOpen } = require('./marketHours');

const MARKETS = {
  CRYPTO: 'crypto',
  FOREX: 'forex',
  STOCKS: 'stocks',
};

// --- helpers ---

// --- Crypto: 24/7, always open ---
function isCryptoOpen() {
  return { open: true, reason: 'Crypto trades 24/7' };
}

// --- Forex: opens Sunday 21:00 UTC, closes Friday 21:00 UTC ---
function isForexOpen(at = new Date()) {
  const open = isForexMarketOpen(at);
  return { open, reason: open ? 'Forex open' : 'Forex closed — weekend session' };
}
// --- Stocks: regular US session, from marketHours.js so DST is right ---
function isStocksOpen(at = new Date()) {
  const open = isUsStockMarketOpen(at);
  return { open, reason: open ? 'Stocks open' : 'Stocks closed — outside US market hours' };
}

// --- Infer market from symbol / name ---
// Symbols we see in your watchlist:
//   XAU/USD, GBP/USD  → forex
//   AAPL, TSLA, NVDA  → stocks
function inferMarket(symbol, name = '') {
  const s = String(symbol || '').toUpperCase();
  if (s === 'US100') return 'index';
  const n = String(name || '').toUpperCase();

  const fiatCodes = ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD', 'KES', 'ZAR', 'XAU'];
  // Forex/metal pairs: XXX/YYY where both sides are supported codes
  if (s.includes('/')) {
    const [a, b] = s.split('/');
    if (fiatCodes.includes(a) && fiatCodes.includes(b)) return MARKETS.FOREX;
  }

  return MARKETS.STOCKS;
}

// --- Main entry point ---
function getMarketStatus(symbol, name = '') {
  const market = inferMarket(symbol, name);

  switch (market) {
    case MARKETS.CRYPTO: return { market, ...isCryptoOpen() };
    case 'index': { const open = isIndexMarketOpen(); return { market, open, reason: open ? 'Index open' : 'Index closed' }; }
    case MARKETS.FOREX:  return { market, ...isForexOpen()  };
    default:             return { market, ...isStocksOpen() };
  }
}

module.exports = {
  MARKETS,
  getMarketStatus,
  inferMarket,
  isCryptoOpen,
  isForexOpen,
  isStocksOpen,
};
