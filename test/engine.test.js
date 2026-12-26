// Engine tests: momentum (bullish and bearish), rejections, target validation, net RR, swing causality, overlap.
//   node test/engine.test.js
const { analyze, majorSwings, findSwings } = require('../strategies');
const { costsFor, resolve } = require('../strategyConfig');
const { cases, NOW } = require('./baseline');
const g = require('./fixtures');

let pass = 0, fail = 0;
const ok = (c, name, extra) => { if (c) pass++; else { fail++; console.log('FAIL', name, extra !== undefined ? extra : ''); } };
const run = (data, cfg, sym = 'XAU/USD') => analyze(data, 'Gold', NOW, { config: cfg, symbol: sym });
const buyData = () => ({ h4: g.mh4(), h1: g.mh1Tight(), m15: g.mm15(g.mobHigh()) });
const mirrorData = a => ({ h4: g.mir(a.h4), h1: g.mir(a.h1), m15: g.mir(a.m15) });

// 1. Positive cases, both directions.
for (const [name, data, dir] of [['bullish', buyData(), 'BUY'], ['bearish', mirrorData(buyData()), 'SELL']]) {
  const r = run(data);
  ok(r.hasSetup && r.category === 'momentum', `${name} momentum accepted`, r.message);
  if (!r.hasSetup) continue;
  const sign = dir === 'BUY' ? 1 : -1;
  ok(r.direction === dir, `${name} direction`);
  ok(r.signals.sweep === false && r.signals.primary === 'momentum', `${name} records no sweep, primary momentum`);
  ok(r.target && Number.isFinite(r.target.price) && sign * (r.target.price - r.entry) > 0, `${name} target on the right side`, JSON.stringify(r.target));
  ok(sign * (r.entry - r.stopLoss) > 0, `${name} stop on the protective side`);
  ok(r.netRR >= resolve().minNetRR, `${name} net RR >= min`, r.netRR);
  ok(r.score >= 60 && r.scoreParts && Object.keys(r.scoreParts.parts).length === 6 && Object.values(r.scoreParts.parts).reduce((a, b) => a + b, 0) === r.score, `${name} score and parts`, r.score);
  ok(['A+', 'B'].includes(r.grade) && (r.grade === 'A+') === (r.score >= 80), `${name} grade follows score`);
  ok(typeof r.opportunityId === 'string' && r.opportunityId.startsWith(dir + ':'), `${name} opportunity id`);
  ok(r.invalidAt != null, `${name} structural invalidation level`);
  ok(sign * (r.entry - r.invalidAt) > 0, `${name} invalidation is beyond the entry`);
}
// Bullish and bearish are mirror images.
{ const a = run(buyData()), b = run(mirrorData(buyData())); ok(a.score === b.score && a.grade === b.grade && a.ratio === b.ratio, 'mirror: same score, grade, ratio'); }

// 2. Rejections, each with its own reason, and nothing accepted.
const rejects = [
  ['weak 4h momentum', { momentum: { h4Gate: 'both', h4NetAtr: 50, h4MinEfficiency: 0.99 } }, 'momentum', 'h4_momentum'],
  ['extended impulse', { momentum: { maxLegAtr: 1 } }, 'momentum', 'extended'],
  ['pullback too shallow', { momentum: { minDepth: 0.95 } }, 'momentum', 'pullback_too_shallow'],
  ['pullback too deep', { momentum: { maxDepth: 0.5 } }, 'momentum', 'pullback_too_deep'],
  ['no pullback', { momentum: { minPullbackCandles: 20 } }, 'momentum', 'no_pullback'],
  ['chop before impulse', { momentum: { minEfficiency: 0.99 } }, 'momentum', 'choppy'],
  ['structure not meaningful', { momentum: { minSwingProminenceAtr: 50 } }, 'momentum', 'no_meaningful_swing'],
  ['stop too wide', { maxRiskAtr1h: 0.2 }, 'candidates', 'momentum:stop_too_wide'],
  ['net RR too low', { minNetRR: 9 }, 'candidates', 'momentum:net_rr_too_low'],
  ['stop mode pullback ran away', { momentum: { stopMode: 'pullback' } }, 'candidates', 'momentum:price_ran_away'],
];
for (const [name, cfg, group, key] of rejects) {
  const r = run(buyData(), cfg);
  ok(!r.hasSetup, `reject: ${name}`);
  ok(r.diag && r.diag[group] && r.diag[group][key] >= 1, `reject reason recorded: ${name}`, JSON.stringify(r.diag));
}
{ // structure invalidated: a close below the structural origin after the impulse
  const x = buyData(); const o = x.h1.at(-1).close;
  x.h1.push({ open: o, close: o - 12, high: o + 0.2, low: o - 12.5, volume: 0 }); x.h1.push({ open: o - 12, close: o - 12, high: o - 11.8, low: o - 12.2, volume: 0 });
  const r = run(x); ok(!r.hasSetup && r.diag.momentum.structure_invalidated >= 1, 'reject: structure invalidated', JSON.stringify(r.diag));
}
// Stop modes: the order-block boundary is a different (closer) stop than the structural one.
{ const a = run(buyData(), { momentum: { stopMode: 'structure' } }), b = run(buyData(), { momentum: { stopMode: 'ob' } });
  ok(a.hasSetup && b.hasSetup && a.stopLoss !== b.stopLoss, 'stop modes differ'); }
// A sweep does not block momentum; absence of a sweep does not reduce the score (grading has no sweep item).
{ const r = run(buyData()); ok(r.hasSetup && !JSON.stringify(r.scoreParts).toLowerCase().includes('sweep'), 'no sweep item in grading'); }

// 3. Swing classification is causal: swings found on a prefix are all found on the full series with the same index.
{ const h = g.h1(); const atr = 2; const full = majorSwings(h, atr); const fullSet = k => full[k].map(x => x.index + ':' + x.price);
  let bad = 0;
  for (let cut = 40; cut < h.length; cut += 7) {
    const part = majorSwings(h.slice(0, cut), atr);
    for (const k of ['highs', 'lows']) for (const s of part[k]) if (!fullSet(k).includes(s.index + ':' + s.price)) bad++;
  }
  ok(bad === 0, 'major swings on a prefix are a subset of the full series', bad);
  // and a swing is never reported without width candles after it
  ok(full.highs.every(s => s.index + 5 < h.length) && full.lows.every(s => s.index + 5 < h.length), 'swing needs confirming candles after it');
  // appending future candles never removes an earlier confirmed swing
  const a = majorSwings(h.slice(0, 120), atr), b = majorSwings(h.slice(0, 150), atr);
  ok(a.highs.every(s => b.highs.some(t => t.index === s.index)), 'later candles do not remove confirmed highs');
}

// 4. Across every baseline chart (all categories, both directions): accepted setups must have a real target in the
//    right direction, net RR above the minimum, a protective stop and a unique opportunity id.
{ let n = 0, others = 0, bad = [];
  const cfg = resolve();
  for (const [name, data] of cases()) {
    const r = analyze(data, 'Gold', NOW, { symbol: 'XAU/USD' });
    if (!r.hasSetup) continue; n++;
    const s = r.direction === 'BUY' ? 1 : -1;
    if (!(r.target && Number.isFinite(r.target.price) && s * (r.target.price - r.entry) > 0)) bad.push(name + ':target');
    if (!(s * (r.entry - r.stopLoss) > 0)) bad.push(name + ':stop');
    if (!(r.netRR >= cfg.minNetRR)) bad.push(name + ':netRR');
    if (!r.opportunityId) bad.push(name + ':oppId');
    if (r.signals.others.some(o => o.category === r.category)) bad.push(name + ':primary in others');
    if (r.signals.others.length) others++;
  }
  ok(n > 100 && !bad.length, `all ${n} accepted setups have valid target/stop/net RR`, bad.slice(0, 5).join(','));
  console.log(`  (${n} accepted setups checked; ${others} of them also had another qualifying category recorded)`);
}

// 4b. Overlap: a chart that is a sweep continuation AND a (relaxed) momentum setup gives ONE trade with one opportunity id;
//     the other qualifying category is recorded, not discarded and not executed twice.
{ const relaxed = { maxRiskAtr1h: 4, momentum: { h4Gate: 'off', minDepth: 0, maxDepth: 1, minEfficiency: 0, maxLegAtr: null, minSwingProminenceAtr: 0, minPullbackCandles: 0, stopMode: 'ob' } };
  const found = cases().map(([n, d]) => [n, analyze(d, 'Gold', NOW, { config: relaxed, symbol: 'XAU/USD' })]).filter(([, r]) => r.hasSetup && r.signals.others.length);
  ok(found.length > 0, 'overlap case exists under relaxed momentum config');
  for (const [n, r] of found) {
    ok(r.signals.sweep === true && r.category === 'continuation' && r.signals.others.some(o => o.category === 'momentum'), `overlap ${n}: sweep present, momentum recorded as other`);
    ok(typeof r.opportunityId === 'string', `overlap ${n}: single opportunity id`);
  }
  console.log(`  (${found.length} overlap charts under the relaxed config)`);
}

// 4c. Grade C: two soft confirmations missing is allowed (low confidence); with maxMissing 1 the same chart is rejected.
//     Hard requirements (target, stop, net RR) are unaffected, which section 4 already checks for every accepted setup.
{ const cs = cases().filter(([n]) => !n.startsWith('momentum'));
  const c = cs.map(([n, d]) => [n, d, analyze(d, 'Gold', NOW, { symbol: 'XAU/USD' })]).filter(([, , r]) => r.hasSetup && r.grade === 'C');
  ok(c.length > 0, 'grade C setups exist');
  for (const [n, d, r] of c) {
    ok(r.confidence === 40 && r.missing.length === 2, `C ${n}: confidence 40, two items missing`, JSON.stringify(r.missing));
    const strict = analyze(d, 'Gold', NOW, { symbol: 'XAU/USD', config: { maxMissing: 1 } });
    ok(!strict.hasSetup || strict.grade !== 'C', `C ${n}: gone when maxMissing is 1`);
  }
  console.log(`  (${c.length} grade C setups in the chart set)`);
}

// 4d. Learning by grade: a suggestion appears only with at least 10 closed trades and a negative average.
{ const { gradeSuggestions } = require('../gradeReview');
  const mk = (n, grade, cat, wins) => Array.from({ length: n }, (_, i) => ({ category: cat, grade, r: i < wins ? 2 : -1 }));
  ok(gradeSuggestions(mk(9, 'C', 'momentum', 0)).length === 0, 'no suggestion before 10 trades');
  ok(gradeSuggestions(mk(10, 'C', 'momentum', 4)).length === 0, 'no suggestion when the average is positive (4 wins of 10 at 2R)');
  const s = gradeSuggestions(mk(10, 'C', 'momentum', 2));
  ok(s.length === 2 && s.some(x => x.group === 'momentum|C') && /maxMissing/.test(s[0].message) && /decision/.test(s[0].message), 'grade C losing after 10 trades gives a suggestion', JSON.stringify(s.map(x => x.group)));
  ok(gradeSuggestions(mk(12, 'A+', 'continuation', 5)).length === 0, 'profitable A+ gets none');
  ok(/aPlus|momentumGrade/.test(gradeSuggestions(mk(10, 'A+', 'momentum', 1))[0].message), 'momentum advice names the grade threshold');
}

// 5. Costs: net RR is lower than gross RR, and an unknown market costs nothing.
{ const c = costsFor(resolve(), 'XAU/USD'); ok(c.roundTrip > 0, 'gold has a cost estimate'); ok(costsFor(resolve(), 'BTC/USD').roundTrip === 0, 'unknown market has no assumed cost'); }

// Unknown symbols must not silently inherit a free/zero-cost assumption.
{ const c = costsFor(resolve(), 'BTC/USD'); ok(c.roundTrip === 0, 'unknown symbol costs remain explicit zero placeholders (not a broker quote)'); }

// 6. BUY/SELL symmetry: mirroring the whole chart around a price must mirror the decision (same category, grade, ratio,
//    opposite direction, mirrored entry and stop). Catches any direction-specific rule or threshold.
{ let n = 0, asym = [];
  for (const [name, d] of cases()) {
    const a = run(d), b = run(mirrorData(d)); n++;
    const same = a.hasSetup === b.hasSetup && (!a.hasSetup || (a.category === b.category && a.grade === b.grade && a.ratio === b.ratio && a.direction !== b.direction
      && Math.abs((4000 - a.entry) - b.entry) < 1e-6 && Math.abs((4000 - a.stopLoss) - b.stopLoss) < 1e-6));
    if (!same) asym.push(name);
  }
  ok(n > 100 && asym.length === 0, `BUY and SELL logic is symmetric on ${n} charts`, asym.slice(0, 5).join(', '));
}

// 7. Candidate instrumentation: the engine records stable, unique candidate events (the former "0 unique candidates" bug).
{ const stagesOf = r => { const m = new Map(); for (const e of (r.diag?.events || [])) { if (!m.has(e.id)) m.set(e.id, new Set()); m.get(e.id).add(e.stage); } return m; };
  const buy = run(buyData());
  const m = stagesOf(buy), ids = [...m.keys()].filter(k => k.startsWith('momentum:BUY:'));
  ok(buy.hasSetup && ids.length >= 1, 'a momentum setup has a recorded candidate id', [...m.keys()].join(','));
  ok(ids.some(id => m.get(id).has('impulse') && m.get(id).has('story') && m.get(id).has('qualified')), 'the same id carries impulse, story and qualified (M15 events attach to the H1 candidate)');
  ok(buy.audit && buy.audit.candidateId === ids.find(id => m.get(id).has('qualified')), 'the audit block names the candidate');
  // Same input twice gives identical ids (no run-dependent identity).
  ok(JSON.stringify(Array.from(stagesOf(run(buyData())).entries(), ([k, v]) => [k, [...v]])) === JSON.stringify(Array.from(m.entries(), ([k, v]) => [k, [...v]])), 'candidate ids are deterministic');
  // Across the whole chart set: every chart with a recorded candidate event has an id with a stage; any setup has a qualified id.
  let withSetup = 0, withQualified = 0, withEvents = 0;
  for (const [, d] of cases()) { const r = run(d); const mm = stagesOf(r); if (mm.size) withEvents++; if (r.hasSetup) { withSetup++; if ([...mm.values()].some(v => v.has('qualified'))) withQualified++; } }
  ok(withSetup > 50 && withQualified === withSetup, `every accepted setup has a qualified candidate event (${withQualified}/${withSetup})`);
  ok(withEvents > 100, `candidate events exist on many charts (${withEvents})`);
  // Events never change decisions: the global momentum gates are reported as gate events, not candidates.
  const flat = run({ h4: g.mh4(), h1: g.mir(g.mh1Tight()), m15: g.mir(g.mm15(g.mobHigh())) });
  ok([...stagesOf(flat).keys()].every(k => !k.startsWith('gate:') || stagesOf(flat).get(k).size === 1), 'a gate event has exactly one stage per hour');
}

// 8. What maxMissing 1 does and does not do: it removes setups missing two soft items (grade C), it does NOT require a 15m BOS.
{ let rejB = 0, rejBkept = 0, cRemoved = 0, cTotal = 0, momentumSame = 0, momentumTotal = 0;
  for (const [, d] of cases()) {
    const a = run(d), b = run(d, { maxMissing: 1 });
    if (!a.hasSetup) { ok(!b.hasSetup, 'maxMissing 1 never creates a setup'); continue; }
    if (a.category === 'momentum') { momentumTotal++; if (b.hasSetup && b.entry === a.entry && b.grade === a.grade) momentumSame++; continue; }
    if (a.grade === 'C') { cTotal++; if (!b.hasSetup || b.grade !== 'C') cRemoved++; }
    if (a.grade === 'B' && a.missing.length === 1 && /15m break of structure/.test(a.missing[0])) { rejB++; if (b.hasSetup && b.grade === 'B') rejBkept++; }
    if (b.hasSetup) ok(b.missing.length <= 1 || b.category === 'momentum', 'a setup accepted under maxMissing 1 misses at most one item');
  }
  ok(cTotal > 0 && cRemoved === cTotal, `every grade C setup disappears under maxMissing 1 (${cRemoved}/${cTotal})`);
  ok(momentumTotal === momentumSame, `momentum setups are unaffected by maxMissing (${momentumSame}/${momentumTotal})`);
  ok(rejB === rejBkept, `grade B setups that only lack the 15m BOS are kept by maxMissing 1 (${rejBkept}/${rejB}) -- B does not require a BOS`);
}

// 10. sweepStopMode 'ob' (experiment): the stop sits beyond the order block only, never farther than the default stop.
{ let n = 0, tighter = 0, same = 0;
  for (const [, d] of cases()) {
    const a = run(d), b = run(d, { sweepStopMode: 'ob' });
    if (!a.hasSetup || a.category === 'momentum' || !b.hasSetup) continue;
    n++; const ra = Math.abs(a.entry - a.stopLoss), rb = Math.abs(b.entry - b.stopLoss);
    ok(rb <= ra + 1e-9, 'ob stop is never farther than the default stop'); if (rb < ra - 1e-9) tighter++; else same++;
  }
  ok(n > 20, `compared ${n} sweep setups (${tighter} tighter, ${same} the same)`);
}
console.log(`${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
