#!/usr/bin/env node
// Runs playbook-v4 several times on the same candles, loosening one rule at a time.
//   node backtest/variants.js data/XAUUSD_M15.csv XAU/USD
// Do not just pick the best line: with few trades it is mostly luck. Check any choice on another year.
const { loadCsv, replay } = require('./lib');
const { analyze, RULES } = require('../playbook');

const [file, symbol = 'XAU/USD'] = process.argv.slice(2);
if (!file) { console.error('Usage: node backtest/variants.js data/XAUUSD_M15.csv XAU/USD'); process.exit(2); }
const { candles } = loadCsv(file);
const base = { ...RULES };

const VARIANTS = [
  ['Your rules as they are', {}, {}],
  ['Zone may be revisited once more', { zoneVisits: 2 }, {}],
  ['Wider stop allowed (3x 1h ATR)', {}, { maxRiskAtr1h: 3 }],
  ['Target 4h levels only', { targetCharts: ['4h'] }, {}],
  ['4h break of structure sets bias', { biasFromBos: true }, {}],
  ['All four together', { zoneVisits: 2, targetCharts: ['4h'], biasFromBos: true }, { maxRiskAtr1h: 3 }],
];

console.log(`${symbol}: ${candles.length} candles. This takes a while.\n`);
for (const [name, rules, config] of VARIANTS) {
  Object.assign(RULES, base, rules);
  const { trades } = replay({ analyzer: analyze, candles, symbol, name: symbol, config });
  const wins = trades.filter(t => t.r > 0).length;
  const net = trades.reduce((a, t) => a + t.r, 0);
  console.log(`${name.padEnd(34)} trades ${String(trades.length).padStart(4)} | win ${trades.length ? Math.round((wins / trades.length) * 100) : 0}% | net ${net.toFixed(1)}R | average ${trades.length ? (net / trades.length).toFixed(2) : '0.00'}R`);
}
Object.assign(RULES, base);
