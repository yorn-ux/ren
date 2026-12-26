module.exports = [
  { symbol: 'XAU/USD', name: 'Gold', type: 'forex' },
  { symbol: 'EUR/USD', name: 'EUR/USD', type: 'forex' },
  // Nasdaq 100 through the QQQ fund (on Twelve Data's free plan). QQQ prices are NOT the NAS100/USTEC prices on a broker.
  { symbol: 'QQQ', name: 'Nasdaq', type: 'stocks' },
];
