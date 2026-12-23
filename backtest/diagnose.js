#!/usr/bin/env node
// Diagnostic experiments on one fixed candle dataset.
// H4 ablation reruns the same engine with only the H4 momentum gate changed.
// Exit experiments reuse the exact baseline fills; overlapping later baseline entries are skipped
// if an alternative exit would still have the previous position open.
const fs = require('fs');
const path = require('path');
const { loadCsv, replay, stats } = require('./lib');
const { merge } = require('../strategyConfig');

function parseArgs(argv) {
  const a = { m15: [], symbol: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--m15') a.m15.push(argv[++i]);
    else if (k === '--symbol') a.symbol.push(argv[++i]);
    else if (k === '--no-guards') a.guards = false;
    else if (k.startsWith('--')) a[k.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i];
  }
  return a;
}
const iso = s => new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ');
const signOf = direction => direction === 'BUY' ? 1 : -1;

function lastConfirmedSwing(bars, end, direction, width = 2, lookback = 80) {
  const start = Math.max(width, end - lookback);
  for (let j = end - width - 1; j >= start; j--) {
    const c = bars[j];
    const before = bars.slice(j - width, j), after = bars.slice(j + 1, j + width + 1);
    if (before.length !== width || after.length !== width) continue;
    if (direction === 'BUY' && before.every(x => x.low > c.low) && after.every(x => x.low > c.low)) return c.low;
    if (direction === 'SELL' && before.every(x => x.high < c.high) && after.every(x => x.high < c.high)) return c.high;
  }
  return null;
}

// Simulate an alternative exit on the exact baseline entry/fill cohort.
// No new signals are generated here; if an alternative exit overlaps the next baseline fill,
// that later trade is skipped to preserve one-position-at-a-time execution.
function matchedExitExperiment(baseTrades, bars, cost, mode, maxHold = 192) {
  const ordered = [...baseTrades].sort((a, b) => a.openedAt - b.openedAt);
  const trades = [];
  let previousExit = -1, skippedOverlap = 0;
  for (const t of ordered) {
    if (t.openedAt <= previousExit) { skippedOverlap++; continue; }
    const sign = signOf(t.direction), buy = sign > 0;
    const risk = Math.abs(t.fill - t.stop);
    const countBefore = trades.length;
    let activeStop = t.stop, partialTaken = false, partialGross = 0, exit = null, reason = 'end_of_data', exitIndex = bars.length - 1;
    const target = t.tp;
    for (let i = t.openedAt + 1; i < bars.length && i - t.openedAt <= maxHold; i++) {
      const b = bars[i];
      const slHit = buy ? b.low <= activeStop : b.high + cost.spread >= activeStop;
      const tpHit = buy ? b.high >= target : b.low + cost.spread <= target;
      if (slHit) {
        exit = activeStop + (buy ? -cost.slippage : cost.slippage);
        reason = partialTaken ? 'breakeven/trailing stop after partial' : 'stop';
        exitIndex = i; break;
      }
      if (tpHit) {
        if (mode === 'partial1R' && !partialTaken) {
          partialGross = 0.5 * risk;
          partialTaken = true;
          exit = target;
          reason = 'partial 1R then target';
          // The 1R level is necessarily crossed before the farther target; stop was not touched.
          const gross = partialGross + 0.5 * sign * (target - t.fill);
          const grossR = gross / risk, r = (gross - cost.commission) / risk;
          trades.push({ ...t, exit, reason, closedT: b.t, bars: i - t.openedAt, grossR: +grossR.toFixed(3), r: +r.toFixed(3), exitMode: mode });
          exitIndex = i;
          break;
        }
        exit = target; reason = 'target'; exitIndex = i; break;
      }
      const reached1R = buy ? b.high >= t.fill + risk : b.low + cost.spread <= t.fill - risk;
      if (mode === 'partial1R' && !partialTaken && reached1R) {
        partialGross = 0.5 * risk; partialTaken = true; activeStop = t.fill; continue;
      }
      if (mode === 'breakeven1R' && reached1R) { activeStop = t.fill; continue; }
      if (mode === 'trailingAfter1R' && reached1R) {
        const swing = lastConfirmedSwing(bars, i, t.direction);
        if (swing != null) {
          const proposed = swing - sign * risk * 0.1;
          if (buy ? proposed > activeStop && proposed < b.close : proposed < activeStop && proposed > b.close + cost.spread) activeStop = proposed;
        }
      }
      if (i - t.openedAt >= maxHold) {
        exit = buy ? b.close : b.close + cost.spread; reason = 'timeout'; exitIndex = i; break;
      }
    }
    if (trades.length === countBefore) {
      if (exit == null) { const b = bars.at(-1); exit = buy ? b.close : b.close + cost.spread; }
      const remaining = partialTaken ? 0.5 : 1;
      const gross = partialGross + remaining * sign * (exit - t.fill);
      const grossR = gross / risk, r = (gross - cost.commission) / risk;
      const b = bars[exitIndex] || bars.at(-1);
      trades.push({ ...t, exit, reason, closedT: b.t, bars: exitIndex - t.openedAt, grossR: +grossR.toFixed(3), r: +r.toFixed(3), exitMode: mode });
    }
    previousExit = exitIndex;
  }
  return { trades, skippedOverlap };
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.m15.length || a.m15.length !== a.symbol.length) {
    console.error('Give one --symbol for every --m15 file. See backtest/README.md.'); process.exit(2);
  }
  const baseOverrides = a.config ? JSON.parse(fs.readFileSync(a.config, 'utf8')) : {};
  const out = a.out || path.join(__dirname, 'diagnostics');
  fs.mkdirSync(out, { recursive: true });

  const thresholds = [0.5, 0.75, 1, 1.25, 1.5, 2];
  const variants = [
    { name: 'current configuration', override: baseOverrides },
    ...thresholds.map(v => ({ name: `net-only ${v} ATR`, override: merge(baseOverrides, { momentum: { h4Gate: 'net', h4NetAtr: v } }) })),
    { name: 'efficiency-only', override: merge(baseOverrides, { momentum: { h4Gate: 'efficiency' } }) },
    { name: 'both gates required', override: merge(baseOverrides, { momentum: { h4Gate: 'both' } }) },
    { name: 'H4 gate disabled (diagnostic ceiling only)', override: merge(baseOverrides, { momentum: { h4Gate: 'off' } }) },
  ];

  const h4Results = {}, exitResults = {}, dataQuality = {}, candidateDiagnostics = {};
  for (let p = 0; p < a.m15.length; p++) {
    const symbol = a.symbol[p], { candles, warnings, gaps = [] } = loadCsv(a.m15[p]);
    if (!candles.length) throw new Error(`${symbol}: no valid candles in ${a.m15[p]}`);
    dataQuality[symbol] = { candles: candles.length, from: iso(candles[0].t), to: iso(candles.at(-1).t), warnings, gaps: gaps.map(g => ({ from: iso(g.from), to: iso(g.to), durationMinutes: g.durationMinutes })) };

    for (const v of variants) {
      const r = replay({ candles, symbol, name: symbol, config: v.override, guards: a.guards, maxHoldBars: a.maxHold ? +a.maxHold : undefined });
      const momentum = r.trades.filter(t => t.category === 'momentum');
      const key = `${symbol} | ${v.name}`;
      h4Results[key] = { allTrades: r.trades.length, momentumTrades: momentum.length, momentumStats: stats(momentum), allStats: stats(r.trades),
        uniqueMomentumCandidates: (r.momentumCandidates || []).length,
        uniqueSweepCandidates: (r.setupCandidates || []).length,
        sweepCandidateLastStates: (r.setupCandidates || []).reduce((acc, c) => { acc[c.reason] = (acc[c.reason] || 0) + 1; return acc; }, {}),
        candidateLastStates: (r.momentumCandidates || []).reduce((acc, c) => { acc[c.reason] = (acc[c.reason] || 0) + 1; return acc; }, {}),
        h4Gate: r.cfg.momentum.h4Gate, h4NetAtr: r.cfg.momentum.h4NetAtr, h4MinEfficiency: r.cfg.momentum.h4MinEfficiency };
      if (v.name === 'current configuration') {
        candidateDiagnostics[symbol] = { perBarRejections: r.rejections, uniqueMomentumCandidates: h4Results[key].uniqueMomentumCandidates, momentumLatestStates: h4Results[key].candidateLastStates, uniqueSweepCandidates: h4Results[key].uniqueSweepCandidates, sweepLatestStates: h4Results[key].sweepCandidateLastStates };
        const modes = ['original', 'breakeven1R', 'partial1R', 'trailingAfter1R'];
        const experiments = {};
        experiments.original = { stats: stats(r.trades), trades: r.trades.length, skippedOverlap: 0 };
        for (const mode of modes.slice(1)) {
          const alt = matchedExitExperiment(r.trades, candles, r.cost, mode, a.maxHold ? +a.maxHold : 192);
          experiments[mode] = { stats: stats(alt.trades), trades: alt.trades.length, skippedOverlap: alt.skippedOverlap };
        }
        exitResults[symbol] = { matchedBaselineEntries: r.trades.length, modes: experiments,
          note: 'Same baseline fills are reused. Trades are skipped if the alternative exit would overlap the next baseline fill; partial 1R realizes half at 1R and moves the remainder stop to breakeven.' };
      }
    }
  }

  const report = { generated: new Date().toISOString(), dataQuality, h4Ablation: h4Results, candidateDiagnostics, matchedEntryExitExperiments: exitResults,
    caveats: ['All thresholds are experimental. This is sensitivity analysis, not parameter optimization.',
      'The H4 gate-off variant is a diagnostic ceiling only, not a recommended live setting.',
      'Exit experiments reuse baseline fills. Alternative exits may skip later baseline trades to preserve one active position.',
      'The news filter and live rollover/Friday entry-clock filter are not replayed. Weekend candles are removed, but open positions are not force-closed before the weekend. Costs must be verified against the actual broker/account.',
      'Results are descriptive and require out-of-sample validation.'] };
  fs.writeFileSync(path.join(out, 'diagnostics.json'), JSON.stringify(report, null, 2));
  const md = [
    '# Backtest diagnostics', '', `Generated ${report.generated}`, '',
    '## Data quality', ...Object.entries(dataQuality).flatMap(([s, d]) => [`### ${s}`, `- ${d.candles} candles: ${d.from} to ${d.to}`, ...d.warnings.map(w => `- WARNING: ${w}`), ...(d.gaps || []).map(g => `- Gap: ${g.from} to ${g.to} (${g.durationMinutes} min)`)]), '',
    '## H4 momentum ablation', '', '| Pair and variant | H4 gate | Net ATR | Efficiency | Momentum trades | Win rate | Avg R | Net R | PF | Max DD R | Unique impulse candidates | Unique sweep candidates |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(h4Results).map(([k, v]) => `| ${k} | ${v.h4Gate} | ${v.h4NetAtr} | ${v.h4MinEfficiency} | ${v.momentumTrades} | ${v.momentumStats.winRate ?? '—'} | ${v.momentumStats.avgR ?? '—'} | ${v.momentumStats.netR ?? '—'} | ${v.momentumStats.profitFactor ?? '—'} | ${v.momentumStats.maxDrawdownR ?? '—'} | ${v.uniqueMomentumCandidates} | ${v.uniqueSweepCandidates} |`), '',
    '## Matched-entry exit experiments', ...Object.entries(exitResults).flatMap(([s, v]) => [`### ${s}`, `- Baseline entry cohort: ${v.matchedBaselineEntries}`, ...Object.entries(v.modes).map(([m, x]) => `- ${m}: ${x.trades} trades, skipped for overlap ${x.skippedOverlap}, win rate ${x.stats.winRate ?? '—'}%, avg R ${x.stats.avgR ?? '—'}, net R ${x.stats.netR ?? '—'}, PF ${x.stats.profitFactor ?? '—'}, max DD ${x.stats.maxDrawdownR ?? '—'}R`), `- ${v.note}`]), '',
    '## Interpretation limits', ...report.caveats.map(x => `- ${x}`), '',
  ].join('\n');
  fs.writeFileSync(path.join(out, 'diagnostics.md'), md);
  console.log(`Diagnostics written to ${out}/diagnostics.md and diagnostics.json`);
}
main();

