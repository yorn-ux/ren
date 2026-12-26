#!/usr/bin/env node
// Replay backtester CLI.
//   node backtest/run.js --m15 data/XAUUSD_M15.csv --symbol XAU/USD [--m15 data/EURUSD_M15.csv --symbol EUR/USD ...]
// Options:
//   --config file.json   override any value of strategyConfig.js (same shape as DEFAULTS)
//   --out dir            where to write report.md, report.json, trades.csv (default backtest/out)
//   --from 2025-01-01 --to 2025-12-31   evaluation window (UTC). Earlier candles are still used as history.
//   --pending-bars 8     how many 15m bars a limit order stays valid        --max-hold 192   bars before a timeout exit
//   --funnel             also count unique candidates per stage and where qualified signals went (slower: analyses blocked bars too)
//   --study              candidate outcome study: stand-alone fixed-2R outcomes for EVERY confirmed candidate, with random and wrong-way controls (implies --funnel)
//   --playbook intraday  run the day-trading playbook (intraday.js) instead of the 4h/1h structure playbook; flat by 20:00 UTC unless --flat-hour N
//   --tp-r N  --breakeven-at R  --partial-at R [--partial-frac F]  --trail-after R   exit-management experiments (same entries)
//   --no-guards          do not apply the daily/streak risk guards          --warmup 1600    15m bars of history before the first signal
// Several --m15/--symbol pairs may be given; they are matched in order.
const fs = require('fs');
const path = require('path');
const { loadCsv, replay, stats, groupBy, REGIME } = require('./lib');
const funnelLib = require('./funnel');
const studyLib = require('./study');

function parseArgs(argv) {
  const a = { m15: [], symbol: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--m15') a.m15.push(argv[++i]); else if (k === '--symbol') a.symbol.push(argv[++i]);
    else if (k === '--no-guards') a.guards = false;
    else if (k === '--funnel') a.funnel = true;
    else if (k === '--study') { a.study = true; a.funnel = true; }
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
  const exitOpts = (a.tpR || a.breakevenAt || a.partialAt || a.trailAfter) ? { tpR: a.tpR ? +a.tpR : null, breakevenAtR: a.breakevenAt ? +a.breakevenAt : null, partialAtR: a.partialAt ? +a.partialAt : null, partialFrac: a.partialFrac ? +a.partialFrac : 0.5, trailAfterR: a.trailAfter ? +a.trailAfter : null } : null;
  const funnels = [], studies = [];
  const all = [], notes = [], rejections = {}, perPair = {}, allMomentumCandidates = [], allSetupCandidates = [];

  a.m15.forEach((file, idx) => {
    const symbol = a.symbol[idx];
    const { candles, warnings, gaps = [] } = loadCsv(file);
    if (candles.length < 2000) notes.push(`${symbol}: only ${candles.length} 15m candles; that is too little history for a meaningful test.`);
    warnings.forEach(w => notes.push(`${symbol}: ${w}`));
    console.log(`${symbol}: ${candles.length} candles ${iso(candles[0].t)} to ${iso(candles.at(-1).t)}; replaying...`);
    const res = replay({ candles, symbol, name: symbol, config, from, to, guards: a.guards, clock: a.clock, funnel: a.funnel, analyzer: a.playbook === 'intraday' ? require('../intraday').analyze : undefined, flatHourUtc: a['flat-hour'] != null ? +a['flat-hour'] : (a.playbook === 'intraday' ? 20 : undefined), exit: exitOpts, holdWeekend: a.holdWeekend, pendingBars: a.pendingBars ? +a.pendingBars : undefined, maxHoldBars: a.maxHold ? +a.maxHold : undefined, warmup: a.warmup ? +a.warmup : undefined });
    all.push(...res.trades);
    if (a.study && res.funnel) studies.push(studyLib.run(symbol, res.bars, res.cost, res.funnel.candidates));
    if (res.funnel) funnels.push(funnelLib.summarize(symbol, res.funnel, res.trades, res.skipped));
    perPair[symbol] = { candles: candles.length, from: iso(candles[0].t), to: iso(candles.at(-1).t), signals: res.signalsSeen, skipped: res.skipped, cost: res.cost, gaps: gaps.map(g => ({ from: iso(g.from), to: iso(g.to), durationMinutes: g.durationMinutes })), openAtEnd: res.openAtEnd };
    allMomentumCandidates.push(...(res.momentumCandidates || []));
    allSetupCandidates.push(...(res.setupCandidates || []));
    for (const [k, n] of Object.entries(res.rejections)) rejections[`${symbol} ${k}`] = n;
  });

  // Aggregate portfolio-level statistics in actual exit order across all symbols.
  all.sort((a, b) => a.closedT - b.closedT || String(a.symbol).localeCompare(String(b.symbol)) || a.id - b.id);

  const keyCP = t => `${t.category} | ${t.symbol}`;
  const report = {
    generated: new Date().toISOString(), engine: 'strategies.js (playbook-v3)', regimeDefinitions: REGIME, config, perPair,
    overall: stats(all),
    byCategoryPair: {}, byCategoryPairGrade: {}, byCategoryPairDirection: {}, byCategoryPairTrend: {}, byCategoryPairVolatility: {},
    momentumWithSweepContext: {}, rejectionsPerBarEvaluation: rejections, uniqueMomentumCandidateRejections: {}, momentumCandidateSummary: {}, uniqueSetupCandidateRejections: {}, setupCandidateSummary: {}, tradeAudit: [], executionModel: {}, notes,
  };
  for (const [cp, list] of Object.entries(groupBy(all, keyCP))) {
    report.byCategoryPair[cp] = stats(list);
    for (const [name, fn, slot] of [['grade', t => t.grade, 'byCategoryPairGrade'], ['direction', t => t.direction, 'byCategoryPairDirection'], ['trend', t => t.trend, 'byCategoryPairTrend'], ['vol', t => t.vol, 'byCategoryPairVolatility']])
      for (const [g, l] of Object.entries(groupBy(list, fn))) report[slot][`${cp} | ${g}`] = stats(l);
  }
  const mom = all.filter(t => t.category === 'momentum');
  for (const [k, l] of Object.entries(groupBy(mom, t => (t.sweep ? 'sweep also present' : 'no sweep') + ' | ' + t.symbol))) report.momentumWithSweepContext[k] = stats(l);

  // Collapse repeated M15 evaluations into one latest-known state per H1 impulse candle.
  const uniqueCandidates = new Map();
  for (const c of allMomentumCandidates) {
    const key = `${c.symbol}|${c.candidateId}`;
    const prior = uniqueCandidates.get(key);
    if (!prior || (c.lastEvaluatedAt || 0) >= (prior.lastEvaluatedAt || 0)) uniqueCandidates.set(key, c);
  }
  const candidateReasons = {};
  for (const c of uniqueCandidates.values()) {
    if (c.reason === 'qualified') continue;
    const key = `${c.symbol} | ${c.direction} | ${c.reason}`;
    candidateReasons[key] = (candidateReasons[key] || 0) + 1;
  }
  report.uniqueMomentumCandidateRejections = candidateReasons;
  report.momentumCandidateSummary = {
    uniqueCandidates: uniqueCandidates.size,
    qualified: [...uniqueCandidates.values()].filter(c => c.reason === 'qualified').length,
    rejected: [...uniqueCandidates.values()].filter(c => c.reason !== 'qualified').length,
    definition: 'Unique H1 impulse candle identity; latest observed gate result across repeated M15 evaluations.',
  };
  const uniqueSetups = new Map();
  for (const c of allSetupCandidates) {
    const key = `${c.symbol}|${c.candidateId}`;
    const prior = uniqueSetups.get(key);
    if (!prior || (c.lastEvaluatedAt || 0) >= (prior.lastEvaluatedAt || 0)) uniqueSetups.set(key, c);
  }
  const setupReasons = {};
  for (const c of uniqueSetups.values()) {
    if (c.reason === 'qualified') continue;
    const key = `${c.symbol} | ${c.category} | ${c.direction} | ${c.reason}`;
    setupReasons[key] = (setupReasons[key] || 0) + 1;
  }
  report.uniqueSetupCandidateRejections = setupReasons;
  report.setupCandidateSummary = {
    uniqueCandidates: uniqueSetups.size,
    qualified: [...uniqueSetups.values()].filter(c => c.reason === 'qualified').length,
    rejected: [...uniqueSetups.values()].filter(c => c.reason !== 'qualified').length,
    definition: 'Unique H1 sweep-candle identity per pair, category and direction; latest observed gate result across repeated M15 evaluations.',
  };
  const losers = all.filter(t => t.r <= 0);
  const median = values => { const a = [...values].sort((x, y) => x - y); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  report.excursion = {
    trades: all.length, losers: losers.length,
    losersThatReached1R: losers.filter(t => (t.mfeR || 0) >= 1).length,
    losersThatReachedHalfR: losers.filter(t => (t.mfeR || 0) >= 0.5).length,
    losersNeverMovedMoreThanQuarterR: losers.filter(t => (t.mfeR || 0) < 0.25).length,
    medianMfeRAll: median(all.map(t => t.mfeR || 0)),
    medianMfeRLosing: median(losers.map(t => t.mfeR || 0)),
    medianMaeRAll: median(all.map(t => t.maeR || 0)),
    stoppedWithin2Bars: all.filter(t => t.bars <= 2 && t.r <= 0).length,
    caveat: '15m OHLC cannot reveal intrabar order. On stop/target exit bars only the conservative known exit-side excursion is included.',
  };
  report.tradeAudit = all.map(t => ({
    id: t.id, symbol: t.symbol, category: t.category, direction: t.direction, grade: t.grade, score: t.score,
    signalT: t.signalT, fillT: t.fillT, closedT: t.closedT, entry: t.entry, fill: t.fill, stop: t.stop, tp: t.tp,
    exit: t.exit, exitReason: t.reason, riskPrice: t.riskPrice, grossR: t.grossR, netR: t.r,
    mfeR: t.mfeR, maeR: t.maeR, mfePrice: t.mfePrice, maePrice: t.maePrice, plannedNetRR: t.plannedNetRR, ratio: t.ratio, barsHeld: t.bars, trend: t.trend, volatility: t.vol, sweep: t.sweep,
    entrySlippageApplied: t.entrySlippageApplied, exitSlippageApplied: t.exitSlippageApplied,
    spreadAssumption: t.spreadAssumption, commissionApplied: t.commissionApplied, audit: t.audit, signalPrice: t.signalPrice, barsSignalToFill: t.openedAt - t.createdAt,
  }));
  if (studies.length) fs.writeFileSync(path.join(out, 'study.csv'), ['symbol,id,category,direction,confirmType,location,regime,outcome,filled,reason,r,mfeR,bars', ...studies.flatMap(s => s.rows).map(x => [x.symbol, x.id, x.category, x.direction, x.confirmType, x.location, x.regime, x.outcome, x.filled, x.reason || x.why, x.r != null ? Math.round(x.r * 1000) / 1000 : '', x.mfeR != null ? Math.round(x.mfeR * 100) / 100 : '', x.bars ?? ''].join(','))].join('\n'));
  report.funnel = funnels; report.exitManagement = exitOpts;
  report.executionModel = {
    inputQuotes: 'Bid OHLC candles.',
    entry: 'BUY limit touch uses bid low + spread; SELL limit touch uses bid high. Entry slippage is applied to the fill.',
    exits: 'BUY stop uses bid low; SELL stop and SELL target checks use ask (bid + spread). Stop exits include slippage; target and timeout exits do not.',
    commission: 'strategyConfig commission is treated as a round-trip price-unit amount and deducted once at close. Spread is applied through bid/ask trigger checks rather than subtracted again as a separate commission.',
    ambiguity: 'If stop and target touch in the same 15m candle, stop is assumed first. Excursion on exit bars excludes the ambiguous opposite extreme.',
    clockFilters: 'The live news filter is not replayed. The rollover (12:45-2:00 AM Nairobi) and Friday-from-20:00-Nairobi entry filters are applied (--no-clock turns them off), and open trades are closed at the market from Friday 21:00 UTC (--hold-weekend turns that off).',
  };

  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
  const cols = ['id', 'symbol', 'category', 'grade', 'score', 'direction', 'signalT', 'fillT', 'closedT', 'entry', 'stop', 'tp', 'fill', 'exit', 'reason', 'bars', 'riskPrice', 'mfeR', 'maeR', 'mfePrice', 'maePrice', 'r', 'grossR', 'plannedNetRR', 'entrySlippageApplied', 'exitSlippageApplied', 'spreadAssumption', 'commissionApplied', 'trend', 'vol', 'sweep', 'others', 'opportunityId', 'signalPrice', 'barsSignalToFill', 'confirmType', 'riskAtr1h', 'priceVsEntryAtr15', 'tapAgeBars15', 'bosAgeBars15', 'storyAgeH1', 'location', 'h4Efficiency', 'missing', 'targetRoomR'];
  fs.writeFileSync(path.join(out, 'trades.csv'), [cols.join(',')].concat(all.map(t => cols.map(c => csvCell(['signalT', 'fillT', 'closedT'].includes(c) ? iso(t[c]) : c === 'barsSignalToFill' ? t.openedAt - t.createdAt : ['confirmType', 'riskAtr1h', 'priceVsEntryAtr15', 'tapAgeBars15', 'bosAgeBars15', 'storyAgeH1', 'location', 'h4Efficiency', 'targetRoomR'].includes(c) ? (typeof t.audit?.[c] === 'number' ? Math.round(t.audit[c] * 100) / 100 : t.audit?.[c]) : c === 'missing' ? (t.audit?.missing || []).join(' + ') : t[c])).join(','))).join('\n'));

  const row = (k, s) => s.trades ? `| ${k} | ${s.trades}${s.smallSample ? ' ⚠' : ''} | ${s.winRate}% | ${s.avgR} | ${s.netR} | ${s.profitFactor ?? '∞'} | ${s.maxDrawdownR} | ${s.longestLosingStreak} |` : `| ${k} | 0 | | | | | | |`;
  const table = (title, obj) => Object.keys(obj).length ? [`### ${title}`, '', '| Group | Trades | Win rate | Avg R | Net R | Profit factor | Max drawdown (R) | Longest losing streak |', '|---|---|---|---|---|---|---|---|', ...Object.entries(obj).map(([k, s]) => row(k, s)), ''] : [];
  const tradeRows = report.tradeAudit.map(t => `| ${t.id} | ${t.symbol} | ${t.category} | ${t.direction} | ${t.grade} | ${iso(t.signalT)} | ${iso(t.fillT)} | ${iso(t.closedT)} | ${t.entry} | ${t.stop} | ${t.tp} | ${t.exit} | ${t.exitReason} | ${t.riskPrice} | ${t.grossR} | ${t.netR} | ${t.mfeR} | ${t.maeR} |`).join('\\n');
  const gapRows = Object.entries(perPair).flatMap(([symbol, p]) => (p.gaps || []).map(g => `- ${symbol}: ${g.from} → ${g.to} (${g.durationMinutes} minutes)`));
  const md = [
    '# Ren backtest report', '', `Generated ${report.generated}. Engine: ${report.engine}.`, '',
    '**Read this first.** These are historical simulation results, not a promise of future performance. A group marked ⚠ has fewer than 30 trades. The news filter is not applied. Review the execution-model assumptions and broker costs below before interpreting results.', '',
    ...Object.entries(perPair).flatMap(([s, p]) => [`- **${s}**: ${p.candles} candles, ${p.from} to ${p.to}. Costs assumed (price units): spread ${p.cost.spread}, slippage ${p.cost.slippage} each side, commission ${p.cost.commission}. Engine setups seen: ${JSON.stringify(p.signals)}. Not traded: ${JSON.stringify(p.skipped)}.`]), '',
    ...notes.map(n => `- ⚠ ${n}`), '',
    '### Exact intraday data gaps', '', ...(gapRows.length ? gapRows : ['- No intraday gaps over two hours detected.']), '',
    ...table('Overall', { all: report.overall }), ...table('By category and pair', report.byCategoryPair), ...table('By category, pair and grade', report.byCategoryPairGrade),
    ...table('By category, pair and direction', report.byCategoryPairDirection), ...table('By category, pair and trend regime', report.byCategoryPairTrend), ...table('By category, pair and volatility regime', report.byCategoryPairVolatility),
    ...table('Momentum: sweep present or not', report.momentumWithSweepContext),
    '### Trade-by-trade audit', '', '| ID | Pair | Category | Direction | Grade | Signal UTC | Fill UTC | Exit UTC | Entry | SL | TP | Exit | Reason | Risk | Gross R | Net R | MFE R | MAE R |', '|---:|---|---|---|---|---|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|', ...(tradeRows ? tradeRows.split('\\n') : ['| — | — | — | — | — | — | — | — | — | — | — | — | No trades | — | — | — | — | — |']), '',
    '### Excursion diagnostics', '', `- Losing trades: ${report.excursion.losers}/${report.excursion.trades}; ${report.excursion.losersThatReached1R} reached 1R, ${report.excursion.losersThatReachedHalfR} reached 0.5R, ${report.excursion.losersNeverMovedMoreThanQuarterR} never exceeded 0.25R.`, `- Median MFE: ${report.excursion.medianMfeRAll}R overall; ${report.excursion.medianMfeRLosing}R on losers. Median MAE: ${report.excursion.medianMaeRAll}R. Stopped within two bars: ${report.excursion.stoppedWithin2Bars}.`, `- ${report.excursion.caveat}`, '',
    ...(studies.length ? [studyLib.markdown(studies), ''] : []),
    ...(funnels.length ? ['### Candidate funnel (unique candidates, not repeated M15 evaluations)', '', ...funnels.map(f => funnelLib.markdown(f)), ''] : ['_Run with --funnel for the candidate funnel and unique-signal counts._', '']),
    '### Execution and cost assumptions', '', `- ${report.executionModel.inputQuotes}`, `- ${report.executionModel.entry}`, `- ${report.executionModel.exits}`, `- ${report.executionModel.commission}`, `- ${report.executionModel.ambiguity}`, `- ${report.executionModel.clockFilters}`, ...Object.entries(perPair).map(([symbol,p])=>`- ${symbol}: spread ${p.cost.spread}, slippage ${p.cost.slippage} each side, commission ${p.cost.commission} (price units; verify against broker/account).`), '',
    '### Rejections per 15-minute evaluation (not unique setups)', '', ...Object.entries(rejections).sort((x, y) => y[1] - x[1]).slice(0, 25).map(([k, n]) => `- ${k}: ${n}`), '',
  ].join('\n');
  fs.writeFileSync(path.join(out, 'report.md'), md);
  console.log(`\n${all.length} trades. Reports written to ${out}/ (report.md, report.json, trades.csv)`);
  console.log(JSON.stringify(report.byCategoryPair, null, 1));
}
main();
