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
{ const { blockedByClock: clockBlock } = require('../strategies');
  ok(clockBlock(new Date('2025-01-07T21:50:00Z')) && clockBlock(new Date('2025-01-07T22:59:00Z')) && !clockBlock(new Date('2025-01-07T23:00:00Z')) && !clockBlock(new Date('2025-01-07T21:30:00Z')), 'rollover 12:45 to 2:00 AM Nairobi blocked');
  ok(clockBlock(new Date('2025-01-10T17:00:00Z')) && !clockBlock(new Date('2025-01-10T16:59:00Z')) && !clockBlock(new Date('2025-01-09T18:00:00Z')), 'Friday from 20:00 Nairobi blocked'); }

// Exit management experiments: same entry, different handling after the fill. Changes act from the next bar; a bar that
// both reaches 1R and hits the stop counts as a stop (checked first).
{ const mkb = fn => { const b = flat(60); b[12] = { ...b[12], low: 98.7 }; fn(b); return b; };
  const base = (fn, ex) => run(mkb(fn), mk('BUY', 99, 97, 108), ex ? { exit: ex } : {});
  const runUp = b => { b[14] = { ...b[14], high: 101.5 }; b[16] = { ...b[16], low: 96 }; };      // +1R, then back through the stop
  const plain = base(runUp); ok(plain.trades.length === 1 && plain.trades[0].r < -1, 'baseline: runs 1R then loses', JSON.stringify(plain.trades[0]));
  const be = base(runUp, { breakevenAtR: 1 }); ok(be.trades.length === 1 && be.trades[0].r > -0.2 && be.trades[0].r < 0, 'breakeven after 1R: the same trade loses only costs', JSON.stringify(be.trades[0]));
  const pt = base(runUp, { partialAtR: 1, partialFrac: 0.5 }); ok(pt.trades.length === 1 && pt.trades[0].r > 0.4 && pt.trades[0].r < 0.5, 'partial at 1R banks half and protects the rest', JSON.stringify(pt.trades[0]));
  const rise = b => { b[14] = { ...b[14], high: 103.5 }; b[16] = { ...b[16], low: 96 }; };
  ok(base(rise).trades[0].r < 0 && base(rise, { tpR: 2 }).trades[0].reason === 'target', 'tp-r 2 takes the target the original 3R/108 target missed');
  const swing = b => { b[14] = { ...b[14], high: 101.5 }; b[15] = { ...b[15], low: 99.5 }; b[19] = { ...b[19], low: 96 }; };
  const tr = base(swing, { trailAfterR: 1 }); ok(tr.trades.length === 1 && tr.trades[0].r > 0 && tr.trades[0].r < 0.3, 'trailing stop follows a confirmed M15 swing low', JSON.stringify(tr.trades[0]));
  // Ambiguity: a bar that reaches 1R and also hits the stop is a plain stop loss, never a breakeven.
  const amb = base(b => { b[14] = { ...b[14], high: 101.5, low: 96 }; }, { breakevenAtR: 1, partialAtR: 1 }); ok(amb.trades[0].r < -1 && !amb.trades[0].partial, 'same bar reaches 1R and stops: stop first', JSON.stringify(amb.trades[0]));
}

// Stop-placement experiment: same entry and target price, stop pushed away by N x 15m ATR; R is measured against the new stop.
{ const withAtr = (dir, e, sl, tp) => { let used = false; return () => used ? { hasSetup: false, message: 'x' } : (used = true, { hasSetup: true, direction: dir, category: 'continuation', grade: 'B', entry: e, stopLoss: sl, target2R: tp, target3R: tp, ratio: '1:2', netRR: 2, opportunityId: dir + ':z', signals: {}, price: 100, audit: { atr15: 1, confirmType: 'rejection' } }); };
  const bars = fn => { const b = flat(60); b[12] = { ...b[12], low: 98.7 }; fn(b); return b; };
  const hit = b => { b[15] = { ...b[15], low: 96.5 }; };
  const base = run(bars(hit), withAtr('BUY', 99, 97, 105)).trades[0], wide = run(bars(hit), withAtr('BUY', 99, 97, 105), { stopExtraAtr15: 1 }).trades[0];
  ok(base.reason.startsWith('stop'), 'baseline stop is hit by a 96.5 low');
  ok(!wide || !wide.reason.startsWith('stop') || wide.bars > base.bars, 'a stop 1 ATR further away survives the same candle');
  const win = b => { b[15] = { ...b[15], high: 105.5 }; };
  const w0 = run(bars(win), withAtr('BUY', 99, 97, 105)).trades[0], w1 = run(bars(win), withAtr('BUY', 99, 97, 105), { stopExtraAtr15: 1 }).trades[0];
  ok(w0.reason === 'target' && w1.reason === 'target' && w1.r < w0.r, 'same target price pays fewer R against the wider stop', `${w0.r} vs ${w1.r}`);
  ok(Math.abs(w1.entry - w0.entry) < 1e-9 && w1.tp === w0.tp, 'entry and target price are unchanged');
}

// Candidate outcome study: the stand-alone simulation follows the same fill and exit rules as the replay.
{ const st = require('./study'); const cost = { spread: 0, slippage: 0, commission: 0 };
  const bars = flat(40);
  const buyOrder = { direction: 'BUY', entry: 99, stop: 97 };
  let b = bars.map(x => ({ ...x })); b[10] = { ...b[10], low: 98.9 }; b[12] = { ...b[12], high: 103.5 };
  let r = st.simulate(b, 8, buyOrder, cost, 'limit'); ok(r.filled && r.reason === 'target' && Math.abs(r.r - 2) < 1e-9, 'limit order fills when touched and reaches the 2R target', JSON.stringify(r));
  b = bars.map(x => ({ ...x })); r = st.simulate(b, 8, buyOrder, cost, 'limit'); ok(!r.filled && r.why === 'expired', 'an order that is never touched expires');
  b = bars.map(x => ({ ...x })); b[10] = { ...b[10], low: 96 }; r = st.simulate(b, 8, buyOrder, cost, 'limit'); ok(!r.filled && r.why === 'invalidated', 'price through the stop before the fill cancels the order');
  b = bars.map(x => ({ ...x })); b[10] = { ...b[10], low: 98.9 }; b[11] = { ...b[11], low: 96.5, high: 104 }; r = st.simulate(b, 8, buyOrder, cost, 'limit'); ok(r.reason === 'stop' && Math.abs(r.r + 1) < 1e-9, 'a candle that touches both stop and target counts as a stop');
  const sell = { direction: 'SELL', entry: 101, stop: 103 }; b = bars.map(x => ({ ...x })); b[10] = { ...b[10], high: 101.1 }; b[12] = { ...b[12], low: 96.5 };
  r = st.simulate(b, 8, sell, cost, 'limit'); ok(r.reason === 'target' && Math.abs(r.r - 2) < 1e-9, 'SELL mirror: target reached');
  const w = st.wilson(2, 21); ok(w[0] < 0.03 && w[1] > 0.25 && w[1] < 0.35, 'Wilson interval for 2 of 21', JSON.stringify(w));
}
// Funnel: does not change which trades are taken, and counts unique candidates, not repeated evaluations.
{ const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-')); const f = path.join(tmp, 'a.csv');
  execFileSync('node', [path.join(__dirname, 'synth.js'), f, 'XAU', '90', '3'], { stdio: 'ignore' });
  const { loadCsv } = require('./lib'); const { candles } = loadCsv(f);
  const cfg = { maxRiskAtr1h: 4, momentum: { h4Gate: 'off', minDepth: 0, maxDepth: 1, minEfficiency: 0, maxLegAtr: null, minSwingProminenceAtr: 0, minPullbackCandles: 0 } };
  const a = replay({ candles, symbol: 'XAU/USD', config: cfg }), b = replay({ candles, symbol: 'XAU/USD', config: cfg, funnel: true });
  ok(JSON.stringify(a.trades.map(t => [t.entry, t.r, t.signalT])) === JSON.stringify(b.trades.map(t => [t.entry, t.r, t.signalT])), 'funnel mode takes exactly the same trades');
  const fn = require('./funnel'); const sum = fn.summarize('XAU/USD', b.funnel, b.trades, b.skipped);
  const unique = Object.values(sum.categories).reduce((n, g) => n + g.unique, 0);
  ok(unique > 0 && unique < b.funnel.evaluations, `unique candidates (${unique}) are far fewer than M15 evaluations (${b.funnel.evaluations})`);
  ok(b.funnel.candidates.every(c => c.stages.length >= 1) && new Set(b.funnel.candidates.map(c => c.id)).size === b.funnel.candidates.length, 'every candidate id is unique');
  ok(sum.opportunities.uniqueQualified >= b.trades.length, 'every filled trade belongs to a qualified opportunity');
  ok(sum.opportunities.filled === b.trades.length, 'filled count in the funnel equals the trade count', `${sum.opportunities.filled} vs ${b.trades.length}`);
  ok(sum.opportunities.uniqueQualified === sum.opportunities.traded + sum.opportunities.neverTradable, 'qualified = ordered + never tradable');
  ok(!fn.markdown(sum).includes('undefined'), 'markdown renders');
}
// Statistics.
{ const s = stats([{ r: 2 }, { r: -1 }, { r: -1 }, { r: 2 }]); ok(s.trades === 4 && s.winRate === 50 && s.avgR === 0.5 && s.profitFactor === 2 && s.maxDrawdownR === 2 && s.longestLosingStreak === 2 && s.smallSample, 'stats', JSON.stringify(s)); }
ok(parseTime('2025-01-06 08:15') === Date.UTC(2025, 0, 6, 8, 15) / 1000 && parseTime('2025.01.06 08:15') === Date.UTC(2025, 0, 6, 8, 15) / 1000 && parseTime('1736151300') === 1736151300 && parseTime('1736151300000') === 1736151300, 'time formats');
{ const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bt-')), 'w.csv');
  fs.writeFileSync(f, 'time,open,high,low,close\n2026-11-06T21:45:00Z,1,2,0.5,1.5\n2026-11-06T22:00:00Z,1,1,1,1\n2026-11-07T10:00:00Z,1,1,1,1\n2026-11-08T21:45:00Z,1,1,1,1\n2026-11-08T22:00:00Z,1,2,0.5,1.5\n2026-11-09T00:15:00Z,1,1,1,1\n');
  const { loadCsv } = require('./lib'); const r = loadCsv(f);
  ok(r.candles.length === 3 && r.warnings.some(w => /weekend/.test(w)), 'New York weekend closure candles are dropped', JSON.stringify(r.candles.map(c => c.t))); ok(r.gaps.length === 1 && r.gaps[0].durationMinutes === 135, 'normal weekend close is not misreported; true intraday gap metadata is retained', JSON.stringify(r.gaps)); }
// Forex session boundaries follow New York local time across EST/EDT.
{ const { isForexMarketOpen } = require('../marketHours');
  ok(!isForexMarketOpen(new Date('2026-01-04T21:59:00Z')) && isForexMarketOpen(new Date('2026-01-04T22:00:00Z')), 'winter Sunday Forex open is 17:00 EST');
  ok(!isForexMarketOpen(new Date('2026-07-05T20:59:00Z')) && isForexMarketOpen(new Date('2026-07-05T21:00:00Z')), 'summer Sunday Forex open is 17:00 EDT');
  ok(isForexMarketOpen(new Date('2026-01-02T21:59:00Z')) && !isForexMarketOpen(new Date('2026-01-02T22:00:00Z')), 'winter Friday Forex close is 17:00 EST');
  ok(isForexMarketOpen(new Date('2026-07-03T20:59:00Z')) && !isForexMarketOpen(new Date('2026-07-03T21:00:00Z')), 'summer Friday Forex close is 17:00 EDT');
}
// CSV integrity: reject malformed OHLC and report duplicates instead of silently trusting them.
{ const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bt-')), 'bad.csv');
  fs.writeFileSync(f, 'time,open,high,low,close\n2026-11-02T10:00:00Z,1,2,0.5,1.5\n2026-11-02T10:00:00Z,1,2,0.5,1.5\n2026-11-02T10:15:00Z,1,0.5,0.8,1.2\n2026-11-02T10:30:00Z,1,nope,0.8,1.2\n');
  const r = require('./lib').loadCsv(f);
  ok(r.candles.length === 1 && r.warnings.some(w => /duplicate/.test(w)) && r.warnings.some(w => /inconsistent OHLC/.test(w)) && r.warnings.some(w => /non-numeric/.test(w)), 'CSV validation drops duplicate, invalid-range and non-numeric rows', JSON.stringify(r));
}
// Trade excursions: ignore the ambiguous fill candle, then record favourable/adverse movement on later bars.
{ const b = flat(60); b[12] = { ...b[12], low: 98.7, high: 110 }; b[13] = { ...b[13], high: 100.5, low: 98.8 }; 
  const r = run(b, mk('BUY', 99, 97, 108), { maxHoldBars: 1 });
  ok(r.trades.length === 1 && r.trades[0].mfeR > 0 && r.trades[0].mfeR < 1 && r.trades[0].maeR > 0, 'MFE/MAE excludes favourable spike in ambiguous fill candle', JSON.stringify(r.trades[0]));
  ok(r.trades[0].riskPrice > 0 && r.trades[0].entrySlippageApplied === COST['XAU/USD'].slippage && r.trades[0].commissionApplied === COST['XAU/USD'].commission, 'trade audit includes risk and applied cost assumptions'); }
{ const b = flat(80); b[12] = { ...b[12], low: 98.7 }; b[14] = { ...b[14], high: 102.5 }; b[16] = { ...b[16], low: 96 };
  const r = run(b, mk('BUY', 99, 97, 108));
  ok(r.trades.length === 1 && r.trades[0].reason.startsWith('stop') && r.trades[0].mfeR >= 1.5 && r.trades[0].maeR >= 1, 'MFE/MAE records favourable run then adverse stop', JSON.stringify(r.trades[0])); }
// Commission is a single round-trip price-unit deduction; spread/side checks and slippage are handled separately.
{ const b = flat(60); b[12] = { ...b[12], low: 98.7 }; b[14] = { ...b[14], high: 105.5 };
  const r = run(b, mk('BUY', 99, 97, 105), { config: { costs: { 'XAU/USD': { spread: 0.2, slippage: 0.1, commission: 0.5 } } } });
  const x = r.trades[0];
  ok(x && Math.abs(x.r - (x.grossR - 0.5 / x.riskPrice)) < 0.002, 'round-trip commission deducted exactly once from net R', JSON.stringify(x)); }
// Sweep setups are also deduplicated across repeated M15 evaluations.
{ let n = 0; const an = () => ({ hasSetup: false, message: 'none', diag: { momentum: {}, candidates: {}, setupEvents: [
    { candidateId: 'continuation:BUY:fixed-sweep', category: 'continuation', direction: 'BUY', reason: ++n < 3 ? 'not_retraced' : 'qualified' }
  ] } });
  const r = run(flat(40), an);
  ok(r.setupCandidates.length === 1 && r.setupCandidates[0].reason === 'qualified', 'sweep setup diagnostics deduplicate repeated M15 evaluations', JSON.stringify(r.setupCandidates)); }
// Repeated 15m evaluations of one H1 impulse collapse to one latest-known candidate state.
{ let n = 0; const an = () => ({ hasSetup: false, message: 'none', diag: { momentum: {}, candidates: {}, momentumEvents: [
    { candidateId: 'BUY:fixed-H1-impulse', direction: 'BUY', reason: ++n < 3 ? 'no_pullback' : 'qualified' }
  ] } });
  const r = run(flat(40), an);
  ok(r.momentumCandidates.length === 1 && r.momentumCandidates[0].reason === 'qualified', 'momentum candidate diagnostics deduplicate repeated M15 evaluations', JSON.stringify(r.momentumCandidates)); }
// The regular report CLI includes the new trade audit and data-quality sections.
{ const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-report-')), csv = path.join(tmp, 'synthetic.csv'), out = path.join(tmp, 'out');
  execFileSync('node', [path.join(__dirname, 'synth.js'), csv, 'XAU', '90', '3'], { stdio: 'ignore' });
  execFileSync('node', [path.join(__dirname, 'run.js'), '--m15', csv, '--symbol', 'XAU/USD', '--out', out, '--no-guards'], { stdio: 'ignore' });
  const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'));
  ok(fs.existsSync(path.join(out, 'report.md')) && Array.isArray(report.tradeAudit) && typeof report.executionModel.clockFilters === 'string', 'regular backtest CLI writes the expanded audit report'); }
// The diagnostic CLI executes and writes both report formats on a synthetic harness dataset.
{ const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-diag-')), csv = path.join(tmp, 'synthetic.csv'), out = path.join(tmp, 'out');
  execFileSync('node', [path.join(__dirname, 'synth.js'), csv, 'XAU', '90', '3'], { stdio: 'ignore' });
  execFileSync('node', [path.join(__dirname, 'diagnose.js'), '--m15', csv, '--symbol', 'XAU/USD', '--out', out, '--no-guards'], { stdio: 'ignore' });
  ok(fs.existsSync(path.join(out, 'diagnostics.md')) && fs.existsSync(path.join(out, 'diagnostics.json')), 'diagnostic CLI writes Markdown and JSON reports'); }
console.log(`${pass} passed, ${fail} failed`); process.exitCode = fail ? 1 : 0;
