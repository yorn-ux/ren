const db = require('./db');
const { isBinanceSupported } = require('./binanceSource');

function ensureSettingsTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);
}
ensureSettingsTable();

function getSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?')
    .run(key, String(value), String(value));
}

function getAccountBalance() {
  return parseFloat(getSetting('account_balance', '1000'));
}

function setAccountBalance(amount) {
  setSetting('account_balance', amount);
}

function getRiskPercent() {
  return parseFloat(getSetting('risk_percent', '1'));
}

function setRiskPercent(percent) {
  setSetting('risk_percent', percent);
}

// Units in one standard lot. Gold is 100 oz; currency pairs are 100,000.
const CONTRACT_SIZE = { 'XAU/USD': 100 };

// account is the active mode's portfolio row (starting_balance, currency).
function calculatePositionSize(entry, stopLoss, symbol, account) {
  const balance = account ? Number(account.starting_balance) : getAccountBalance();
  const currency = account?.currency || 'USD';
  const riskPercent = getRiskPercent();
  const riskAmount = balance * (riskPercent / 100);

  const priceDistance = Math.abs(entry - stopLoss);
  if (priceDistance === 0) {
    return { error: 'Entry and stop loss cannot be equal' };
  }

  // Prices are in USD, so a cent account's risk is converted first.
  const riskUsd = currency === 'CENTS' ? riskAmount / 100 : riskAmount;
  const units = riskUsd / priceDistance;

  // Crypto (routed through Binance) = trade in raw units/coins, always with
  // enough decimal precision to show fractional amounts on small accounts.
  // Everything else (forex, gold) = standard lots, see CONTRACT_SIZE.
  const isCrypto = isBinanceSupported(symbol);
  const isForex = !isCrypto;

  const lots = isForex ? (units / (CONTRACT_SIZE[symbol] || 100000)).toFixed(4) : null;

  // Always keep enough decimal precision — 6 decimals covers small accounts
  // trading fractional crypto units, and is still readable for larger ones.
  const unitsDisplay = units.toFixed(6);

  return {
    accountBalance: balance,
    currency,
    riskPercent,
    riskAmount: riskAmount.toFixed(2),
    priceDistance: priceDistance.toFixed(5),
    units: unitsDisplay,
    lots,
    isForex,
  };
}

module.exports = {
  getAccountBalance,
  setAccountBalance,
  getRiskPercent,
  setRiskPercent,
  calculatePositionSize,
};
