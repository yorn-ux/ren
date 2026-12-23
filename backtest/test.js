// Backtester integrity tests. node backtest/test.js
const { replay, stats, parseTime } = require('./lib');
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
let pass = 0, fail = 0;
const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log('FAIL', n, x ?? ''); } };

// flat market at 100, 15m bars from 2025-01-06
const T0 = Date.UTC(2025, 0, 6) / 1000;
const flat = n => Array.from({ length: n }, (_, i) => ({ t: T0 + i * 900, open: 100, high: 100.05, low: 99.95, close: 100, volume: 0 }));
const COST = { 'XAU/USD': { spread: 0.2, slippage: 0.1, commission: 0 } };
const mk = (dir, entry, stop, tp) => { let used = false; return () => used ? { hasSetup: false, message: 'x' } : (used = true, { hasSetup: true, direction: dir, category: 'momentum', grade: 'B', entry, stopLoss: stop, target2R: tp, target3R: tp, ratio: '1:2', netRR: 2, opportunityId: dir + entry, signals: { others: [], sweep: false, fvg: true, bos_h1: true } }); };
const run = (bars, analyzer, extra = {}) => replay({ candles: bars, symbol: 'XAU/USD', config: { costs: COST }, analyzer, warmup: 10, guards: false, ...extra });

// Orders created at bar close can only fill from the NEXT bar; the signal bar itself never fills.
{ const b = flat(40); b[10] = { ...b[10], low: 98 };                               // signal fires at bar 10 (its low already touches the entry)
  const r = run(b, mk('BUY', 99, 97, 105)); ok(r.trades.length === 0 || r.trades[0].openedAt > 10, 'no fill on the signal bar'); }
// BUY: ask = bid + spread. Entry 99 not touched by bid low 98.9 (ask 99.1), touched by 98.7 (ask 98.9).
{ const b = flat(40); b[12] = { ...b[12], low: 98.9 }; const r = run(b, mk('BUY', 99, 97, 105)); ok(r.trades.length === 0, 'BUY does not fill when only the bid touches the entry'); }
{ const b = flat(60); b[12] = { ...b[12], low: 98.7 }; b[14] = { ...b[14], high: 105.5 }; const r = run(b, mk('BUY', 99, 97, 105));
  ok(r.trades.length === 1 && r.trades[0].reason === 'target', 'BUY fills at the ask and reaches the target', JSON.stringify(r.trades[0]));
  if (r.trades[0]) { const t = r.trades[0]; ok(Math.abs(t.fill - 99.1) < 1e-9, 'BUY fill includes slippage', t.fill); ok(t.r > 0 && t.r < (105 - 99) / (99.1 - 97) + 1e-9, 'net R is below gross because of slippage', t.r); } }
// Stop and target in the same candle: stop first.
{ const b = flat(60); b[12] = { ...b[12], low: 98.7 }; b[14] = { ...b[14], high: 106, low: 96 }; const r = run(b, mk('BUY', 99, 97, 105));
  ok(r.trades.length === 1 && r.trades[0].reason.startsWith('stop') && r.trades[0].r < -1, 'same candle stop and target: stop first, loss beyond -1R by slippage', JSON.stringify(r.trades[0])); }
// Target touched in the fill bar itself is ignored.
{ const b = flat(60); b[12] = { ...b[12], low: 98.7, high: 106 }; const r = run(b, mk('BUY', 99, 97, 105)); ok(!r.trades.length || r.trades[0].reason !== 'target' || r.trades[0].bars > 0, 'no target on the fill bar'); }
// SELL mirror: bid high reaches entry; exits at ask.
{ const b = flat(60); b[12] = { ...b[12], high: 101.1 }; b[14] = { ...b[14], low: 94.5 }; const r = run(b, mk('SELL', 101, 103, 95));
  ok(r.trades.length === 1 && r.trades[0].reason === 'target' && r.trades[0].r > 0, 'SELL fills and reaches the target', JSON.stringify(r.trades[0])); }
{ const b = flat(60); b[12] = { ...b[12], high: 101.1 }; b[14] = { ...b[14], high: 102.9 }; const r = run(b, mk('SELL', 101, 103, 95));
  ok(r.trades.length === 1 && r.trades[0].reason.startsWith('stop'), 'SELL stop uses the ask (high + spread)', JSON.stringify(r.trades[0])); }
// Order expires; one position at a time; the same opportunity is never taken twice.
{ const r = run(flat(60), mk('BUY', 90, 88, 99), { pendingBars: 5 }); ok(r.trades.length === 0 && r.skipped.expired === 1, 'unfilled order expires'); }
{ let n = 0; const an = () => (n++ < 30 ? { hasSetup: true, direction: 'BUY', category: 'momentum', grade: 'B', entry: 99, stopLoss: 97, target2R: 105, target3R: 105, ratio: '1:2', netRR: 2, opportunityId: 'same', signals: { others: [] } } : { hasSetup: false, message: '' });
  const b = flat(80); b[12] = { ...b[12], low: 98.7 }; b[14] = { ...b[14], high: 106 }; const r = run(b, an);
  ok(r.trades.length === 1, 'same opportunity id is executed only once', r.trades.length); }
// No look-ahead: the engine is handed only candles up to the current bar. Check that the last candle given to the analyzer is never later than 'now'.
{ let bad = 0; const b = flat(120).map((c, i) => ({ ...c, close: 100 + i }));
  const an = (data, name, now) => { const lastM15 = data.m15.at(-2); if (lastM15.close !== 100 + Math.round((now.getTime() / 1000 - T0) / 900) - 1) bad++; return { hasSetup: false, message: '' }; };
  run(b, an); ok(bad === 0, 'analyzer sees nothing after the current bar', bad); }
// Replaying a truncated history gives the same signals as the full history up to the cut (no future data leaks in).
{ const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-')); const f = path.join(tmp, 'a.csv');
  execFileSync('node', [path.join(__dirname, 'synth.js'), f, 'XAU', '60', '5'], { stdio: 'ignore' });
  const { loadCsv } = require('./lib'); const { candles } = loadCsv(f);
  const cfg = { maxRiskAtr1h: 4, momentum: { h4Gate: 'off', minDepth: 0, maxDepth: 1, minEfficiency: 0, maxLegAtr: null, minSwingProminenceAtr: 0, minPullbackCandles: 0 } };   // relaxed, to get some signals out of random data
  const { analyze } = require('../strategies');
  const rec = log => (d, n, now, o) => { const r = analyze(d, n, now, o); log.set(now.getTime(), JSON.stringify([r.hasSetup, r.entry, r.stopLoss, r.diag])); return r; };
  const cut = 4200, A = new Map(), B = new Map();
  replay({ candles, symbol: 'XAU/USD', config: cfg, guards: false, analyzer: rec(A) });
  replay({ candles: candles.slice(0, cut), symbol: 'XAU/USD', config: cfg, guards: false, analyzer: rec(B) });
  let same = 0, diff = 0; for (const [t, v] of B) { if (A.get(t) === v) same++; else if (A.has(t)) diff++; }
  ok(same > 1000 && diff === 0, `engine output at every bar is identical with and without later candles (${same} bars compared)`, diff); }
// Excursion: a trade that first runs +1.5R and then stops out is recorded with mfeR >= 1.5.
{ const b = flat(80); b[12] = { ...b[12], low: 98.7 }; b[14] = { ...b[14], high: 102.5 }; b[16] = { ...b[16], low: 96 }; const r = run(b, mk('BUY', 99, 97, 108));
  ok(r.trades.length === 1 && r.trades[0].reason.startsWith('stop') && r.trades[0].mfeR >= 1.5 && r.trades[0].maeR >= 1, 'excursion recorded for a trade that ran then reversed', JSON.stringify(r.trades[0])); }
// Weekend: an open trade is closed before the Friday close; --hold-weekend keeps it.
{ const fri = Date.UTC(2025, 0, 10, 18, 0) / 1000; const b = Array.from({ length: 40 }, (_, i) => ({ t: fri + i * 900, open: 100, high: 100.05, low: 99.95, close: 100, volume: 0 }));
  b[1] = { ...b[1], low: 98.7 };
  const on = run(b, mk('BUY', 99, 90, 120), { warmup: 0, clock: false }), off = run(b, mk('BUY', 99, 90, 120), { warmup: 0, clock: false, holdWeekend: true });
  ok(on.trades.length === 1 && on.trades[0].reason === 'weekend close', 'trade closed before the Friday close', JSON.stringify(on.trades[0])); ok(off.trades.length === 0, 'hold-weekend keeps the trade open'); }
// Clock filter: no setups in the rollover or late Friday (Nairobi time).
{ const { clockBlock } = require('../clockFilter');
  ok(clockBlock(new Date('2025-01-07T21:50:00Z')) && clockBlock(new Date('2025-01-07T22:59:00Z')) && !clockBlock(new Date('2025-01-07T23:00:00Z')) && !clockBlock(new Date('2025-01-07T21:30:00Z')), 'rollover 12:45 to 2:00 AM Nairobi blocked');
  ok(clockBlock(new Date('2025-01-10T17:00:00Z')) && !clockBlock(new Date('2025-01-10T16:59:00Z')) && !clockBlock(new Date('2025-01-09T18:00:00Z')), 'Friday from 20:00 Nairobi blocked'); }
// Statistics.
{ const s = stats([{ r: 2 }, { r: -1 }, { r: -1 }, { r: 2 }]); ok(s.trades === 4 && s.winRate === 50 && s.avgR === 0.5 && s.profitFactor === 2 && s.maxDrawdownR === 2 && s.longestLosingStreak === 2 && s.smallSample, 'stats', JSON.stringify(s)); }
ok(parseTime('2025-01-06 08:15') === Date.UTC(2025, 0, 6, 8, 15) / 1000 && parseTime('2025.01.06 08:15') === Date.UTC(2025, 0, 6, 8, 15) / 1000 && parseTime('1736151300') === 1736151300 && parseTime('1736151300000') === 1736151300, 'time formats');
{ const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bt-')), 'w.csv');
  fs.writeFileSync(f, 'time,open,high,low,close\n2026-11-06T21:45:00Z,1,2,0.5,1.5\n2026-11-06T22:00:00Z,1,1,1,1\n2026-11-07T10:00:00Z,1,1,1,1\n2026-11-08T21:45:00Z,1,1,1,1\n2026-11-08T22:00:00Z,1,2,0.5,1.5\n');
  const { loadCsv } = require('./lib'); const r = loadCsv(f);
  ok(r.candles.length === 2 && r.warnings.some(w => /weekend/.test(w)), 'weekend closure candles are dropped', JSON.stringify(r.candles.map(c => c.t))); }
console.log(`${pass} passed, ${fail} failed`); process.exitCode = fail ? 1 : 0;
