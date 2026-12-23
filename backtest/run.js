#!/usr/bin/env node
// Replay backtester CLI.
//   node backtest/run.js --m15 data/XAUUSD_M15.csv --symbol XAU/USD [--m15 data/EURUSD_M15.csv --symbol EUR/USD ...]
// Options:
//   --config file.json   override any value of strategyConfig.js (same shape as DEFAULTS)
//   --out dir            where to write report.md, report.json, trades.csv (default backtest/out)
//   --from 2025-01-01 --to 2025-12-31   evaluation window (UTC). Earlier candles are still used as history.
//   --pending-bars 8     how many 15m bars a limit order stays valid        --max-hold 192   bars before a timeout exit
//   --no-guards          do not apply the daily/streak risk guards          --warmup 1600    15m bars of history before the first signal
// Several --m15/--symbol pairs may be given; they are matched in order.
const fs = require('fs');
const path = require('path');
const { loadCsv, replay, stats, groupBy, REGIME } = require('./lib');

function parseArgs(argv) {
  const a = { m15: [], symbol: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--m15') a.m15.push(argv[++i]); else if (k === '--symbol') a.symbol.push(argv[++i]);
    else if (k === '--no-guards') a.guards = false;
    else if (k === '--hold-weekend') a.holdWeekend = true; else if (k === '--no-clock') a.clock = false;
    else if (k.startsWith('--')) a[k.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i];
  }
  return a;
}
const csvCell = v => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
const iso = s => new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ');

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.m15.length || a.m15.length !== a.symbol.length) { console.error('Give one --symbol for every --m15 file. See backtest/README.md.'); process.exit(2); }
  const config = a.config ? JSON.parse(fs.readFileSync(a.config, 'utf8')) : {};
  const out = a.out || path.join(__dirname, 'out'); fs.mkdirSync(out, { recursive: true });
  const from = a.from ? Date.parse(a.from + 'T00:00:00Z') / 1000 : null, to = a.to ? Date.parse(a.to + 'T23:59:59Z') / 1000 : null;
  const all = [], notes = [], rejections = {}, perPair = {};

  a.m15.forEach((file, idx) => {
    const symbol = a.symbol[idx];
    const { candles, warnings } = loadCsv(file);
    if (candles.length < 2000) notes.push(`${symbol}: only ${candles.length} 15m candles; that is too little history for a meaningful test.`);
    warnings.forEach(w => notes.push(`${symbol}: ${w}`));
    console.log(`${symbol}: ${candles.length} candles ${iso(candles[0].t)} to ${iso(candles.at(-1).t)}; replaying...`);
    const res = replay({ candles, symbol, name: symbol, config, from, to, guards: a.guards, clock: a.clock, holdWeekend: a.holdWeekend, pendingBars: a.pendingBars ? +a.pendingBars : undefined, maxHoldBars: a.maxHold ? +a.maxHold : undefined, warmup: a.warmup ? +a.warmup : undefined });
    all.push(...res.trades);
    perPair[symbol] = { candles: candles.length, from: iso(candles[0].t), to: iso(candles.at(-1).t), signals: res.signalsSeen, skipped: res.skipped, cost: res.cost, openAtEnd: res.openAtEnd };
    for (const [k, n] of Object.entries(res.rejections)) rejections[`${symbol} ${k}`] = n;
  });

  const keyCP = t => `${t.category} | ${t.symbol}`;
  const report = {
    generated: new Date().toISOString(), engine: 'strategies.js (playbook-v3)', regimeDefinitions: REGIME, config, perPair,
    overall: stats(all),
    byCategoryPair: {}, byCategoryPairGrade: {}, byCategoryPairDirection: {}, byCategoryPairTrend: {}, byCategoryPairVolatility: {},
    momentumWithSweepContext: {}, rejectionsPerBarEvaluation: rejections, notes,
  };
  for (const [cp, list] of Object.entries(groupBy(all, keyCP))) {
    report.byCategoryPair[cp] = stats(list);
    for (const [name, fn, slot] of [['grade', t => t.grade, 'byCategoryPairGrade'], ['direction', t => t.direction, 'byCategoryPairDirection'], ['trend', t => t.trend, 'byCategoryPairTrend'], ['vol', t => t.vol, 'byCategoryPairVolatility']])
      for (const [g, l] of Object.entries(groupBy(list, fn))) report[slot][`${cp} | ${g}`] = stats(l);
  }
  const losers = all.filter(t => t.r <= 0), med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  report.excursion = { trades: all.length, losers: losers.length,
    losersThatReached1RFirst: losers.filter(t => t.mfeR >= 1).length, losersThatReachedHalfR: losers.filter(t => t.mfeR >= 0.5).length, losersNeverMovedInFavour: losers.filter(t => t.mfeR < 0.25).length,
    medianFavourableR_all: med(all.map(t => t.mfeR)), medianFavourableR_losers: med(losers.map(t => t.mfeR)), stoppedWithin2Bars: all.filter(t => t.bars <= 2 && t.r <= 0).length };
  const mom = all.filter(t => t.category === 'momentum');
  for (const [k, l] of Object.entries(groupBy(mom, t => (t.sweep ? 'sweep also present' : 'no sweep') + ' | ' + t.symbol))) report.momentumWithSweepContext[k] = stats(l);

  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
  const cols = ['id', 'symbol', 'category', 'grade', 'score', 'direction', 'signalT', 'fillT', 'closedT', 'entry', 'stop', 'tp', 'fill', 'exit', 'reason', 'bars', 'mfeR', 'maeR', 'r', 'grossR', 'plannedNetRR', 'trend', 'vol', 'sweep', 'others', 'opportunityId'];
  fs.writeFileSync(path.join(out, 'trades.csv'), [cols.join(',')].concat(all.map(t => cols.map(c => csvCell(['signalT', 'fillT', 'closedT'].includes(c) ? iso(t[c]) : t[c])).join(','))).join('\n'));

  const row = (k, s) => s.trades ? `| ${k} | ${s.trades}${s.smallSample ? ' ⚠' : ''} | ${s.winRate}% | ${s.avgR} | ${s.netR} | ${s.profitFactor ?? '∞'} | ${s.maxDrawdownR} | ${s.longestLosingStreak} |` : `| ${k} | 0 | | | | | | |`;
  const table = (title, obj) => Object.keys(obj).length ? [`### ${title}`, '', '| Group | Trades | Win rate | Avg R | Net R | Profit factor | Max drawdown (R) | Longest losing streak |', '|---|---|---|---|---|---|---|---|', ...Object.entries(obj).map(([k, s]) => row(k, s)), ''] : [];
  const md = [
    '# Ren backtest report', '', `Generated ${report.generated}. Engine: ${report.engine}.`, '',
    '**Read this first.** These numbers describe how the rules would have behaved on the candles you supplied, with the cost assumptions below, one position at a time, stop assumed first when stop and target fall in the same candle. They are NOT a promise of future results. A group marked ⚠ has fewer than 30 trades and says almost nothing. The live news filter is not applied here; the rollover/Friday clock filter and weekend close are (unless you turned them off).', '',
    ...Object.entries(perPair).flatMap(([s, p]) => [`- **${s}**: ${p.candles} candles, ${p.from} to ${p.to}. Costs assumed (price units): spread ${p.cost.spread}, slippage ${p.cost.slippage} each side, commission ${p.cost.commission}. Engine setups seen: ${JSON.stringify(p.signals)}. Not traded: ${JSON.stringify(p.skipped)}.`]), '',
    ...notes.map(n => `- ⚠ ${n}`), '',
    ...table('Overall', { all: report.overall }), ...table('By category and pair', report.byCategoryPair), ...table('By category, pair and grade', report.byCategoryPairGrade),
    ...table('By category, pair and direction', report.byCategoryPairDirection), ...table('By category, pair and trend regime', report.byCategoryPairTrend), ...table('By category, pair and volatility regime', report.byCategoryPairVolatility),
    ...table('Momentum: sweep present or not', report.momentumWithSweepContext),
    '### How far trades moved before closing', '', `- Losing trades: ${report.excursion.losers} of ${report.excursion.trades}. Of those, ${report.excursion.losersThatReached1RFirst} had first moved 1R in your favour, ${report.excursion.losersThatReachedHalfR} had moved 0.5R, and ${report.excursion.losersNeverMovedInFavour} never moved more than 0.25R in your favour.`, `- Stopped out within 2 bars (30 minutes) of filling: ${report.excursion.stoppedWithin2Bars}. Median best move in your favour: ${report.excursion.medianFavourableR_all}R (all trades), ${report.excursion.medianFavourableR_losers}R (losers).`, '- Many losers that first reached 0.5R to 1R suggest the direction is fine and exits or targets are the problem. Losers that never moved in favour suggest the entry or direction is wrong.', '',
    '### Why candidates were rejected (counted once per 15m bar evaluation, so the same idea is counted many times)', '', ...Object.entries(rejections).sort((x, y) => y[1] - x[1]).slice(0, 25).map(([k, n]) => `- ${k}: ${n}`), '',
  ].join('\n');
  fs.writeFileSync(path.join(out, 'report.md'), md);
  console.log(`\n${all.length} trades. Reports written to ${out}/ (report.md, report.json, trades.csv)`);
  console.log(JSON.stringify(report.byCategoryPair, null, 1));
}
main();
