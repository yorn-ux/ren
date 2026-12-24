#!/usr/bin/env node
// Controlled ablation: the SAME candles, costs, guards and clock; one setting changed per experiment.
//   node backtest/ablate.js --m15 data/XAUUSD_M15.csv --symbol XAU/USD --m15 data/EURUSD_M15.csv --symbol EUR/USD [--out backtest/out-ablate]
//        [--exp name1,name2]   run only these (names from --list)     [--list]  print experiment names
//        [--common-range]      limit every pair to the date range that ALL pairs have (fair comparison)
//        [--from 2025-01-01 --to 2026-12-20]   explicit evaluation window (UTC)
// How to read the result: every experiment is compared with the baseline on identical data. A different trade set means a
// different (not better) sample. With few trades the differences are noise. Nothing here picks a "best" setting.
const fs = require('fs');
const path = require('path');
const { loadCsv, replay, stats } = require('./lib');

const ENTRY = {
  baseline: {},
  'no-grade-C (maxMissing 1)': { maxMissing: 1 },
  'only A+ and one-missing B off (maxMissing 0)': { maxMissing: 0 },
  'h4_momentum gate off': { momentum: { h4Gate: 'off' } },
  'h4_momentum stricter (net 1.5 ATR, eff 0.35)': { momentum: { h4NetAtr: 1.5, h4MinEfficiency: 0.35 } },
  'opposing_zone off': { momentum: { opposingZoneAtr: -99 } },
  'opposing_zone 0.5 ATR': { momentum: { opposingZoneAtr: 0.5 } },
  'break_not_this_impulse off': { momentum: { requireFreshBreak: false } },
  'no_pullback: 0 candles needed': { momentum: { minPullbackCandles: 0 } },
  'choppy filter off': { momentum: { minEfficiency: 0 } },
  'too_far 1.5 ATR': { maxEntryAtr: 1.5 },
  'too_far 0.7 ATR (stricter)': { maxEntryAtr: 0.7 },
  'reversal: no 4h zone required': { reversalRequiresH4Zone: false },
  'confirmation: BOS only': { confirmMode: 'bos' },
  'confirmation: BOS and rejection': { confirmMode: 'both' },
  'confirmation: zone touch only (weakest)': { confirmMode: 'tap' },
  'minRR 2.5 (stricter)': { minRR: 2.5 },
  'max stop 1.5 x 1h ATR (stricter)': { maxRiskAtr1h: 1.5 },
};
// Exit experiments: identical entry signals (baseline config), different handling after the fill.
const EXITS = {
  'exit: current (target 2R or 3R)': null,
  'exit: fixed 2R target': { tpR: 2 },
  'exit: fixed 1.5R target': { tpR: 1.5 },
  'exit: breakeven after 1R': { breakevenAtR: 1 },
  'exit: half off at 1R, rest to target, stop to breakeven': { partialAtR: 1, partialFrac: 0.5 },
  'exit: trail behind confirmed M15 swing after 1R': { trailAfterR: 1 },
  'exit: breakeven after 1R + fixed 2R': { breakevenAtR: 1, tpR: 2 },
};

const a = { m15: [], symbol: [] };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const k = argv[i];
  if (k === '--m15') a.m15.push(argv[++i]); else if (k === '--symbol') a.symbol.push(argv[++i]);
  else if (k === '--list') a.list = true; else if (k === '--common-range') a.common = true;
  else if (k.startsWith('--')) a[k.slice(2)] = argv[++i];
}
const names = [...Object.keys(ENTRY), ...Object.keys(EXITS)];
if (a.list) { console.log(names.join('\n')); process.exit(0); }
if (!a.m15.length || a.m15.length !== a.symbol.length) { console.error('Give one --symbol for every --m15 file.'); process.exit(2); }
const chosen = a.exp ? a.exp.split(',').map(s => s.trim()) : names;
const iso = s => new Date(s * 1000).toISOString().slice(0, 10);
const out = a.out || path.join(__dirname, 'out-ablate'); fs.mkdirSync(out, { recursive: true });

const data = a.m15.map((f, i) => ({ symbol: a.symbol[i], ...loadCsv(f) }));
let from = a.from ? Date.parse(a.from + 'T00:00:00Z') / 1000 : null, to = a.to ? Date.parse(a.to + 'T23:59:59Z') / 1000 : null;
const notes = [];
if (a.common && data.length > 1) {
  from = Math.max(from || 0, ...data.map(d => d.candles[0].t)); to = Math.min(to || Infinity, ...data.map(d => d.candles.at(-1).t));
  notes.push(`Common range: ${iso(from)} to ${iso(to)} (the part of the history that every pair has). Earlier candles of each pair are still used as warm-up history.`);
  if (to <= from) { console.error('The pairs have no common date range.'); process.exit(2); }
}
for (const d of data) notes.push(`${d.symbol}: ${d.candles.length} candles, ${iso(d.candles[0].t)} to ${iso(d.candles.at(-1).t)}${(d.gaps || []).length ? `, ${(d.gaps || []).length} data gaps left as they are (not filled)` : ''}.`);

const rows = [];
for (const name of chosen) {
  const entryCfg = ENTRY[name], exit = EXITS[name];
  if (entryCfg === undefined && exit === undefined) { console.error('Unknown experiment:', name, '(see --list)'); process.exit(2); }
  const per = {}, all = [];
  for (const d of data) {
    const res = replay({ candles: d.candles, symbol: d.symbol, name: d.symbol, config: entryCfg || {}, exit: exit || null, from, to });
    per[d.symbol] = stats(res.trades); all.push(...res.trades);
  }
  all.sort((x, y) => x.closedT - y.closedT);
  const buy = all.filter(t => t.direction === 'BUY'), sell = all.filter(t => t.direction === 'SELL');
  rows.push({ name, kind: entryCfg !== undefined ? 'entry' : 'exit', all: stats(all), per, buy: stats(buy), sell: stats(sell) });
  const s = rows.at(-1).all; console.log(`${name}: ${s.trades} trades, avg ${s.avgR}R, net ${s.netR}R`);
}
fs.writeFileSync(path.join(out, 'ablation.json'), JSON.stringify({ notes, from, to, rows }, null, 1));
const f = s => s.trades ? `${s.trades}${s.smallSample ? ' ⚠' : ''} / ${s.winRate}% / ${s.avgR} / ${s.netR} / ${s.profitFactor ?? '∞'} / ${s.maxDrawdownR}` : '0';
const base = rows.find(r => r.name === 'baseline');
const md = ['# Ren ablation report', '', '**Read this first.** Each row changes ONE thing against identical data, costs, guards and clock rules. Cells: trades / win rate / avg R / net R / profit factor / max drawdown R. ⚠ = fewer than 30 trades: too few to draw conclusions. A different set of trades is a different sample, not proof of a better rule, and no row is a recommendation. Several rows change the same few trades, so differences are mostly noise at these sample sizes.', '', ...notes.map(n => `- ${n}`), '',
  ...['entry', 'exit'].flatMap(kind => [`## ${kind === 'entry' ? 'Entry filters' : 'Exit management (entry signals identical)'}`, '', `| Experiment | All pairs | ${data.map(d => d.symbol).join(' | ')} | BUY | SELL |`, `|---|---|${data.map(() => '---|').join('')}---|---|`,
    ...rows.filter(r => r.kind === kind).map(r => `| ${r.name} | ${f(r.all)} | ${data.map(d => f(r.per[d.symbol])).join(' | ')} | ${f(r.buy)} | ${f(r.sell)} |`), ''])].join('\n');
fs.writeFileSync(path.join(out, 'ablation.md'), md);
console.log(`\nWritten to ${out}/ablation.md and ablation.json${base ? '' : ' (baseline not included, so nothing to compare against)'}`);
