#!/usr/bin/env node
// Validation of entry-quality changes. Same candles, costs, guards and clock for every configuration; one thing changes at a time.
//   node backtest/validate.js --m15 data/XAUUSD_M15.csv --symbol XAU/USD --m15 data/EURUSD_M15.csv --symbol EUR/USD --out backtest/out-validate
//     [--label main]                      name of this dataset in the report
//     [--dev-end 2025-12-31 --val-end 2026-06-30]   chronological development / validation / final-test split (UTC dates, by signal time)
//     [--only A,B,C]                      run only these configurations (keys in --list)       [--list]
// Every configuration is replayed ONCE over the whole file and trades are then sliced by signal date, so guards, open
// positions and warm-up are never reset at a period boundary. Results are cached per configuration in --out, so an
// interrupted run continues where it stopped (delete the folder to start again).
const fs = require('fs');
const path = require('path');
const { loadCsv, replay, stats } = require('./lib');
const { DEFAULTS } = require('../strategyConfig');

const scaleCosts = k => Object.fromEntries(Object.entries(DEFAULTS.costs).map(([s, c]) => [s, { spread: c.spread * k, slippage: c.slippage * k, commission: c.commission * k }]));
const CONFIGS = [
  { key: 'A', label: 'A  original', config: {} },
  { key: 'B', label: 'B  maxMissing 1', config: { maxMissing: 1 } },
  { key: 'C', label: 'C  15m BOS required', config: { confirmMode: 'bos' } },
  { key: 'D', label: 'D  BOS and rejection required', config: { confirmMode: 'both' } },
  { key: 'A-cost2', label: 'A  with costs x2', config: { costs: scaleCosts(2) } },
  { key: 'B-cost2', label: 'B  with costs x2', config: { maxMissing: 1, costs: scaleCosts(2) } },
  { key: 'A-cost0', label: 'A  with zero costs', config: { costs: scaleCosts(0) } },
  { key: 'B-cost0', label: 'B  with zero costs', config: { maxMissing: 1, costs: scaleCosts(0) } },
  ...[0.5, 1, 1.5].flatMap(x => ['A', 'B'].map(c => ({ key: `${c}-stop${x}`, label: `${c}  stop pushed ${x} x 15m ATR further (same entry and target price)`, config: c === 'B' ? { maxMissing: 1 } : {}, replay: { stopExtraAtr15: x } }))),
  { key: 'A-buf0.3', label: 'A  stop buffer 0.3 x 1h ATR (was 0.1; also changes RR filters)', config: { stopBufferAtr: 0.3 } },
];

const a = { m15: [], symbol: [] }; const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) { const k = argv[i]; if (k === '--m15') a.m15.push(argv[++i]); else if (k === '--symbol') a.symbol.push(argv[++i]); else if (k === '--list') a.list = true; else if (k.startsWith('--')) a[k.slice(2)] = argv[++i]; }
if (a.list) { console.log(CONFIGS.map(c => `${c.key.padEnd(12)} ${c.label}`).join('\n')); process.exit(0); }
if (!a.m15.length || a.m15.length !== a.symbol.length) { console.error('Give one --symbol for every --m15 file.'); process.exit(2); }
const out = a.out || path.join(__dirname, 'out-validate'); fs.mkdirSync(out, { recursive: true });
const only = a.only ? new Set(a.only.split(',')) : null;
const data = a.m15.map((f, i) => ({ symbol: a.symbol[i], ...loadCsv(f) }));
const iso = s => new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ');
const ts = d => Date.parse(d + 'T23:59:59Z') / 1000;

// ---- run (or load from cache) ----
const results = {};
for (const c of CONFIGS) {
  if (only && !only.has(c.key)) continue;
  const cache = path.join(out, `trades-${c.key}.json`);
  if (fs.existsSync(cache)) { results[c.key] = JSON.parse(fs.readFileSync(cache, 'utf8')); console.log(`${c.key}: loaded from cache`); continue; }
  const trades = [];
  for (const d of data) {
    const r = replay({ candles: d.candles, symbol: d.symbol, name: d.symbol, config: c.config, ...(c.replay || {}) });
    trades.push(...r.trades.map(t => ({ ...t, symbol: d.symbol })));
  }
  trades.sort((x, y) => x.signalT - y.signalT);
  results[c.key] = trades; fs.writeFileSync(cache, JSON.stringify(trades));
  const s = stats(trades); console.log(`${c.key}: ${s.trades} trades${s.trades ? `, avg ${s.avgR}R, net ${s.netR}R` : ''}`);
}

// ---- helpers ----
const half = t => { const d = new Date(t * 1000); return `${d.getUTCFullYear()}${d.getUTCMonth() < 6 ? 'H1' : 'H2'}`; };
const year = t => String(new Date(t * 1000).getUTCFullYear());
const periodOf = t => a['dev-end'] ? (t <= ts(a['dev-end']) ? 'development' : (a['val-end'] && t <= ts(a['val-end']) ? 'validation' : 'final test')) : null;
const cell = s => s.trades ? `${s.trades}${s.smallSample ? '⚠' : ''} / ${s.winRate}% / ${s.avgR} / ${s.netR} / ${s.profitFactor ?? '∞'} / ${s.maxDrawdownR}` : '0';
const HEAD = 'trades / win% / avg R / net R / PF / max DD (R)';
const SEGS = [
  ['All', () => true],
  ...data.map(d => [d.symbol, t => t.symbol === d.symbol]),
  ...[...new Set(Object.values(results).flat().map(t => year(t.signalT)))].sort().map(y => [y, t => year(t.signalT) === y]),
  ...[...new Set(Object.values(results).flat().map(t => half(t.signalT)))].sort().map(h => [h, t => half(t.signalT) === h]),
  ['BUY', t => t.direction === 'BUY'], ['SELL', t => t.direction === 'SELL'],
  ['continuation', t => t.category === 'continuation'], ['reversal', t => t.category === 'reversal'], ['momentum', t => t.category === 'momentum'],
  ...(a['dev-end'] ? ['development', 'validation', 'final test'].map(p => [`period: ${p}`, t => periodOf(t.signalT) === p]) : []),
];
const L = [`# Entry-quality validation — dataset "${a.label || 'main'}"`, '',
  `Candles: ${data.map(d => `${d.symbol} ${d.candles.length} (${iso(d.candles[0].t)} to ${iso(d.candles.at(-1).t)} UTC)`).join('; ')}.`,
  `Cells: ${HEAD}. ⚠ = under 30 trades, too few to conclude anything. Trades are assigned to a period by SIGNAL time.`, ''];

// 1. Is B doing what was intended?
if (results.A && results.B) {
  const A = results.A, B = results.B, idB = new Set(B.map(t => t.opportunityId + t.symbol)), idA = new Set(A.map(t => t.opportunityId + t.symbol));
  const miss = t => (t.audit?.missing || []).length;
  const sweepB = B.filter(t => t.category !== 'momentum');
  const removed = A.filter(t => !idB.has(t.opportunityId + t.symbol)), added = B.filter(t => !idA.has(t.opportunityId + t.symbol));
  const rejOnly = t => t.audit?.confirmType === 'rejection';
  L.push('## 1. What maxMissing 1 actually changes', '',
    '`maxMissing` is read in strategies.js (`if (missing.length > SETTINGS.maxMissing) reject too_much_missing`). It applies only to continuation and reversal, never to momentum (which has its own 100-point score). It does not touch the confirmation test (BOS or rejection is still enough), it only limits how many of these four soft items may be absent: no FVG with the order block, no 15m BOS, no 4h zone at the sweep (continuation), and "reversal against the 4h structure" (always present for a reversal). Grade C is exactly "two items missing".', '',
    `- Check: every sweep trade in B misses at most one item: **${sweepB.every(t => miss(t) <= 1) ? 'true' : 'FALSE'}** (${sweepB.length} trades). In A: ${A.filter(t => t.category !== 'momentum' && miss(t) >= 2).length} sweep trades missed two items (grade C).`,
    `- Trades in A but not in B (removed): ${removed.length} — rejection-only ${removed.filter(rejOnly).length}, with BOS ${removed.length - removed.filter(rejOnly).length}; grades ${JSON.stringify(removed.reduce((m, t) => (m[t.grade] = (m[t.grade] || 0) + 1, m), {}))}.`,
    `- Rejection-only trades that REMAIN in B: ${B.filter(rejOnly).length} (grade B missing only the BOS, plus momentum). So B does not remove all rejection-only entries; C and D do.`,
    `- Trades in B that A did not take (a freed slot or a later signal): ${added.length}. Sequencing effects mean B is not simply A minus its grade-C trades.`, '',
    `Removed trades: ${stats(removed).trades ? cell(stats(removed)) : '0'}. Added trades: ${added.length ? cell(stats(added)) : '0'}.`, '');
}

// 2. Comparison
const main = ['A', 'B', 'C', 'D'].filter(k => results[k]);
if (main.length) {
  L.push('## 2. Configuration comparison (A original, B maxMissing 1, C BOS required, D BOS and rejection required)', '', `| Segment | ${main.map(k => CONFIGS.find(c => c.key === k).label).join(' | ')} |`, `|---|${main.map(() => '---|').join('')}`);
  for (const [name, f] of SEGS) L.push(`| ${name} | ${main.map(k => cell(stats(results[k].filter(f)))).join(' | ')} |`);
  L.push('', '### By pair and year', '', `| Segment | ${main.map(k => k).join(' | ')} |`, `|---|${main.map(() => '---|').join('')}`);
  for (const d of data) for (const y of [...new Set(results[main[0]].map(t => year(t.signalT)))].sort()) L.push(`| ${d.symbol} ${y} | ${main.map(k => cell(stats(results[k].filter(t => t.symbol === d.symbol && year(t.signalT) === y)))).join(' | ')} |`);
  L.push('');
}

// 3. Concentration, costs
for (const k of ['A', 'B'].filter(k => results[k])) {
  const T = results[k], wins = T.filter(t => t.r > 0).sort((x, y) => y.r - x.r), net = T.reduce((s, t) => s + t.r, 0), f = v => Math.round(v * 100) / 100;
  L.push(`## 3${k === 'A' ? 'a' : 'b'}. Where the result of ${k} comes from`, '',
    `- ${T.length} trades, net ${f(net)}R. Without the best winner: ${f(net - (wins[0]?.r || 0))}R. Without the best two: ${f(net - (wins[0]?.r || 0) - (wins[1]?.r || 0))}R. Without the best three: ${f(net - wins.slice(0, 3).reduce((s, t) => s + t.r, 0))}R.`,
    `- Winners: ${wins.length}, total +${f(wins.reduce((s, t) => s + t.r, 0))}R; losers ${T.length - wins.length}, total ${f(T.filter(t => t.r <= 0).reduce((s, t) => s + t.r, 0))}R.`,
    `- Biggest contributors: ${wins.slice(0, 5).map(t => `${t.symbol} ${t.category} ${t.direction} ${iso(t.signalT).slice(0, 10)} ${t.r > 0 ? '+' : ''}${f(t.r)}R`).join('; ')}.`,
    `- Biggest losers: ${[...T].filter(t => t.r <= 0).sort((x, y) => x.r - y.r).slice(0, 3).map(t => `${t.symbol} ${t.category} ${t.direction} ${iso(t.signalT).slice(0, 10)} ${f(t.r)}R`).join('; ')}.`, '');
}
const costKeys = ['A', 'A-cost0', 'A-cost2', 'B', 'B-cost0', 'B-cost2'].filter(k => results[k]);
if (costKeys.length > 2) L.push('## 3c. Cost sensitivity', '', `| Configuration | ${HEAD} |`, '|---|---|', ...costKeys.map(k => `| ${CONFIGS.find(c => c.key === k).label} | ${cell(stats(results[k]))} |`), '', 'Costs x2 and zero are stress tests around the placeholder costs in strategyConfig.js (not your broker\'s real spread). Costs change the plan\'s net RR filter, so the trade set can differ slightly.', '');

// 4. Chronological periods
L.push('## 4. Chronological results (nothing here is "unseen" unless the dataset is one you had never looked at)', '', `| Period | ${main.join(' | ')} |`, `|---|${main.map(() => '---|').join('')}`);
const periods = [...new Set(Object.values(results).flat().map(t => half(t.signalT)))].sort();
for (const p of periods) L.push(`| ${p} | ${main.map(k => cell(stats(results[k].filter(t => half(t.signalT) === p)))).join(' | ')} |`);
L.push('');

// 5. Entry quality: rejection-only vs BOS (configuration A)
if (results.A) {
  const med = xs => { xs = xs.filter(Number.isFinite).sort((p, q) => p - q); return xs.length ? Math.round(xs[Math.floor(xs.length / 2)] * 100) / 100 : '-'; };
  const pct = (T, f) => T.length ? `${Math.round(T.filter(f).length / T.length * 100)}% (${T.filter(f).length})` : '-';
  const groups = [['rejection only', t => t.audit?.confirmType === 'rejection'], ['15m BOS (with or without rejection)', t => t.audit?.confirmType !== 'rejection']];
  const rows = [['trades', T => T.length], ['win rate', T => T.length ? `${Math.round(T.filter(t => t.r > 0).length / T.length * 100)}%` : '-'], ['avg R', T => T.length ? Math.round(T.reduce((s, t) => s + t.r, 0) / T.length * 100) / 100 : '-'],
    ['median stop distance, 1h ATR', T => med(T.map(t => t.audit?.riskAtr1h))], ['median stop distance, 15m ATR', T => med(T.map(t => t.audit?.riskAtr15))],
    ['median price vs entry at signal (15m ATR; + = price already beyond the entry)', T => med(T.map(t => t.audit?.priceVsEntryAtr15))],
    ['median distance entry to unbroken 15m structure level (15m ATR)', T => med(T.map(t => t.audit?.structureDistAtr15))],
    ['median order block height (15m ATR)', T => med(T.map(t => t.audit?.obHeightAtr15))],
    ['filled on the first bar after the signal', T => pct(T, t => t.openedAt - t.createdAt <= 1)],
    ['median bars from signal to fill', T => med(T.map(t => t.openedAt - t.createdAt))],
    ['median MFE (R)', T => med(T.map(t => t.mfeR))], ['median MAE (R)', T => med(T.map(t => t.maeR))],
    ['reached 0.5R', T => pct(T, t => t.mfeR >= 0.5)], ['reached 1R', T => pct(T, t => t.mfeR >= 1)], ['reached 1.5R', T => pct(T, t => t.mfeR >= 1.5)],
    ['never above 0.25R', T => pct(T, t => t.mfeR < 0.25)], ['stopped within 2 bars', T => pct(T, t => t.reason.startsWith('stop') && t.bars <= 2)],
    ['grade C share', T => pct(T, t => t.grade === 'C')]];
  L.push('## 5. Entry quality, configuration A: rejection-only entries against entries with a 15m break of structure', '', `| Measure | ${groups.map(g => g[0]).join(' | ')} |`, '|---|---|---|');
  for (const [name, f] of rows) L.push(`| ${name} | ${groups.map(g => f(results.A.filter(g[1]))).join(' | ')} |`);
  L.push('');
}

// 6. Stops
const stopKeys = ['A', 'A-stop0.5', 'A-stop1', 'A-stop1.5', 'A-buf0.3', 'B', 'B-stop0.5', 'B-stop1', 'B-stop1.5'].filter(k => results[k]);
if (stopKeys.length > 2) {
  L.push('## 6. Stop placement (entries and target prices unchanged; R is measured against the new stop, so each trade still risks 1R)', '', `| Configuration | ${HEAD} | stopped within 2 bars | reached 1R |`, '|---|---|---|---|');
  for (const k of stopKeys) { const T = results[k]; L.push(`| ${CONFIGS.find(c => c.key === k).label} | ${cell(stats(T))} | ${T.length ? Math.round(T.filter(t => t.reason.startsWith('stop') && t.bars <= 2).length / T.length * 100) + '%' : '-'} | ${T.length ? Math.round(T.filter(t => t.mfeR >= 1).length / T.length * 100) + '%' : '-'} |`); }
  L.push('', 'A wider stop with the same target price lowers the reward-to-risk of every trade, so it only helps if it removes enough noise stop-outs. Wider stops also hold trades longer, which changes which later signals are taken.', '');
}
fs.writeFileSync(path.join(out, 'validation.md'), L.join('\n'));
fs.writeFileSync(path.join(out, 'validation.json'), JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, T]) => [k, { overall: stats(T) }])), null, 1));
console.log(`\nWritten to ${out}/validation.md`);
