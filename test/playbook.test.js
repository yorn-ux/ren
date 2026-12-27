// playbook-v4 checks.   node test/playbook.test.js
const { analyze, outsideHours } = require('../playbook');
const { resolve } = require('../strategyConfig');
const { cases } = require('./baseline');

let pass = 0, fail = 0;
const ok = (c, name, extra) => { if (c) pass++; else { fail++; console.log('FAIL', name, extra ?? ''); } };
const at = s => new Date(s);

ok(!outsideHours('XAU/USD', at('2026-12-28T08:00:00Z')), 'gold opens 8am London');
ok(!!outsideHours('XAU/USD', at('2026-12-28T17:00:00Z')), 'gold closed at 5pm London');
ok(!outsideHours('US100', at('2026-12-28T14:30:00Z')), 'nasdaq opens 9:30 New York');
ok(!!outsideHours('US100', at('2026-12-28T19:00:00Z')), 'nasdaq closed at 2pm New York');

// Random trending charts: whatever is accepted must obey the hard rules.
function series(seed) {
  let s = seed; const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const m15 = []; let p = 2000, drift = 0;
  for (let i = 0; i < 9000; i++) {
    if (i % 96 === 0) drift = (r() - 0.42) * 0.5;
    const o = p, c = o + drift + (r() - 0.5) * (r() < 0.04 ? 14 : 3);
    m15.push({ t: 1700000000 + i * 900, open: o, close: c, high: Math.max(o, c) + r() * 1.2, low: Math.min(o, c) - r() * 1.2, volume: 0 }); p = c;
  }
  return m15;
}
function group(c, size) {
  const out = [];
  for (const x of c) { const t = Math.floor(x.t / size) * size, l = out.at(-1); if (l && l.t === t) { l.high = Math.max(l.high, x.high); l.low = Math.min(l.low, x.low); l.close = x.close; } else out.push({ ...x, t }); }
  return out;
}
let n = 0; const grades = {}, bad = [];
const data = [...cases().map(([, d]) => d)];
for (let seed = 1; seed <= 12; seed++) {
  const all = series(seed), h1 = group(all, 3600), h4 = group(all, 14400);
  for (let i = 3000; i < all.length; i += 7) {
    const t = all[i].t, upto = a => a.filter(x => x.t <= t).slice(-200);
    data.push({ m15: all.slice(i - 299, i + 1), h1: upto(h1), h4: upto(h4).slice(-120) });
  }
}
for (const d of data) {
  const r = analyze(d, 'Gold', new Date(), { symbol: 'XAU/USD', ignoreClock: true });
  if (!r.hasSetup) continue;
  n++; grades[`${r.grade} ${r.signals.sweep ? 'sweep' : 'nosweep'}`] = (grades[`${r.grade} ${r.signals.sweep ? 'sweep' : 'nosweep'}`] || 0) + 1;
  const s = r.direction === 'BUY' ? 1 : -1;
  if (!(s * (r.entry - r.stopLoss) > 0)) bad.push('stop');
  if (!(s * (r.target.price - r.entry) >= 2 * s * (r.entry - r.stopLoss) - 1e-9)) bad.push('rr');
  if (!(r.netRR >= resolve().minNetRR)) bad.push('netRR');
  if (r.grade === 'A+' && !r.signals.sweep) bad.push('A+ without sweep');
  if (!r.signals.sweep && !r.tags.includes('fvg')) bad.push('no-sweep B without FVG');
  if (!r.tags.includes('choch') || !['bos_h1', 'sd_zone_fresh', 'sd_zone_failed'].some(t => r.tags.includes(t))) bad.push('tags');
  if (!new RegExp(`^(4h|4h unclear, 1h) ${r.direction === 'BUY' ? 'bullish' : 'bearish'}`).test(r.biasText)) bad.push('against trend');
  if (r.tags.includes('bias_1h') && r.grade !== 'B') bad.push('1h bias above B');
}
console.log(`  ${n} setups from ${data.length} charts`, grades);
ok(n > 0, 'the engine can find setups');
ok(!bad.length, 'every setup obeys the hard rules', [...new Set(bad)].join(', '));
console.log(`${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
