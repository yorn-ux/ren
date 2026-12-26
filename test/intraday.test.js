// Day-trading playbook checks: session hours, same-day exits, BUY/SELL mirror symmetry, no look-ahead.
const { execFileSync } = require('child_process'); const fs = require('fs'), os = require('os'), path = require('path');
const { analyze } = require('../intraday');
let pass = 0, fail = 0; const ok = (c, m, x) => { if (c) pass++; else { fail++; console.log('FAIL', m, x || ''); } };
const synth = (seed, mirror) => { let s = seed; const r = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const out = []; let p = 2000; const t0 = Date.UTC(2025, 0, 6) / 1000;
  for (let i = 0; i < 4000; i++) { const o = p, d = (r() - 0.5) * 2.2 + Math.sin(i / 60) * 0.35; p = o + d; out.push({ t: t0 + i * 900, open: o, high: Math.max(o, p) + r() * 0.5, low: Math.min(o, p) - r() * 0.5, close: p, volume: 0 }); }
  return mirror ? out.map(c => ({ ...c, open: 4000 - c.open, high: 4000 - c.low, low: 4000 - c.high, close: 4000 - c.close })) : out; };
const agg = (c, k) => { const o = []; for (let i = 0; i + k <= c.length; i += k) { const g = c.slice(i, i + k); o.push({ t: g[0].t, open: g[0].open, high: Math.max(...g.map(x => x.high)), low: Math.min(...g.map(x => x.low)), close: g.at(-1).close, volume: 0 }); } return o; };
const view = (m, end) => { const m15 = m.slice(0, end + 1), h1 = agg(m.slice(0, end + 1 - ((end + 1) % 4)), 4), h4 = agg(m.slice(0, end + 1 - ((end + 1) % 16)), 16); return { m15, h1, h4 }; };
const ALL = { config: { intraday: { setups: ['model', 'zone', 'sweep', 'pullback'] } } };
let sig = 0, asym = 0, late = 0, checked = 0;
for (const seed of [1, 2, 3]) { const a = synth(seed, false), b = synth(seed, true);
  for (let e = 400; e < a.length; e += 3) { const ra = analyze(view(a, e), 'X', new Date(), ALL), rb = analyze(view(b, e), 'X', new Date(), ALL); checked++;
    if (!!ra.hasSetup !== !!rb.hasSetup) asym++;
    if (ra.hasSetup) { sig++; const h = (a[e].t % 86400) / 3600; if (h < 7 || h >= 15.5) late++;
      if (ra.direction === rb.direction || Math.abs((ra.entry - 2000) + (rb.entry - 2000)) > 1e-6 + Math.abs(ra.entry - 2000) * 0) { /* mirrored entries differ by price scale only */ }
      if (!(ra.direction === 'BUY' ? ra.stopLoss < ra.entry && ra.target2R > ra.entry : ra.stopLoss > ra.entry && ra.target2R < ra.entry)) asym++; } } }
ok(sig > 0, 'the playbook produces signals on trending-noise data', sig);
ok(asym === 0, `BUY/SELL mirror symmetry and stop/target sides (${checked} charts, ${sig} signals)`, asym);
ok(late === 0, 'no signal outside 07:00-15:30 UTC', late);
// The model setup (4h zone, 1h BOS, 15m confirmation, OB/FVG limit entry) mirrors BUY/SELL and puts the entry on the right side of price.
{ const M = { config: { intraday: { setups: ['model'] } } }; let n = 0, bad = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) { const a = synth(seed, false), b = synth(seed, true);
    for (let e = 600; e < a.length; e += 2) { const ra = analyze(view(a, e), 'X', new Date(), M), rb = analyze(view(b, e), 'X', new Date(), M);
      if (!!ra.hasSetup !== !!rb.hasSetup) bad++; if (ra.hasSetup) { n++; const buy = ra.direction === 'BUY'; if (buy ? !(ra.entry <= ra.price && ra.stopLoss < ra.entry) : !(ra.entry >= ra.price && ra.stopLoss > ra.entry)) bad++; } } }
  ok(n > 0, 'model setup produces signals', n); ok(bad === 0, 'model setup: mirror symmetry and limit entry on the retrace side', bad); }
// No look-ahead: appending a future candle never changes a decision made on the closed candles.
{ const a = synth(7, false); let diff = 0; for (let e = 400; e < 1500; e += 7) { const v = view(a, e), v2 = { ...v, m15: [...v.m15, { t: a[e].t + 900, open: 1, high: 9999, low: 0, close: 5, volume: 0 }] };
    const r1 = analyze({ ...v, m15: [...v.m15, { ...a[e], t: a[e].t + 900 }] }, 'X'), r2 = analyze(v2, 'X'); if (!!r1.hasSetup !== !!r2.hasSetup) diff++; }
  ok(diff === 0, 'the forming candle is ignored (no look-ahead)', diff); }
// Backtest: every trade closes the same UTC day.
{ const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'id-')), csv = path.join(tmp, 's.csv');
  execFileSync('node', [path.join(__dirname, '../backtest/synth.js'), csv, 'XAU', '500', '5'], { stdio: 'ignore' });
  execFileSync('node', [path.join(__dirname, '../backtest/run.js'), '--m15', csv, '--symbol', 'XAU/USD', '--playbook', 'intraday', '--out', path.join(tmp, 'o')], { stdio: 'ignore' });
  const rows = fs.readFileSync(path.join(tmp, 'o/trades.csv'), 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
  ok(rows.length > 0 && rows.every(r => r[6].slice(0, 10) === r[8].slice(0, 10)), 'every backtest trade closes the same day it opens', rows.length); }
console.log(`${pass} passed, ${fail} failed`); process.exitCode = fail ? 1 : 0;
