// Records what the engine outputs for a fixed set of charts, so changes to the engine can be compared.
//   node test/baseline.js save [file]      write a snapshot
//   node test/baseline.js compare [file]   compare the current engine with a snapshot
const fs = require('fs');
const path = require('path');
const { analyze } = require('../strategies');
const g = require('./fixtures');

const NOW = new Date('2026-12-22T09:00:00Z');
const bases = {
  buy: () => ({ h4: g.h4(), h1: g.h1(), m15: g.m15() }),
  buyZone: () => ({ h4: g.h4zone(), h1: g.h1(), m15: g.m15() }),
  reversalBuy: () => ({ h4: g.h4rev(), h1: g.h1(), m15: g.m15() }),
  momentum: () => ({ h4: g.mh4(), h1: g.mh1(), m15: g.mm15(2068.1) }),
};
const mirror = a => ({ h4: g.mir(a.h4), h1: g.mir(a.h1), m15: g.mir(a.m15) });

// Small seeded random generator, so every run perturbs the charts the same way.
function rng(seed) { let s = seed; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; }
function perturb(a, r, amount) {
  const jig = arr => arr.map(c => {
    const o = c.open + (r() - 0.5) * amount, cl = c.close + (r() - 0.5) * amount;
    return { ...c, open: o, close: cl, high: Math.max(c.high + (r() - 0.5) * amount, o, cl), low: Math.min(c.low + (r() - 0.5) * amount, o, cl) };
  });
  const cut = Math.floor(r() * 6);
  return { h4: jig(a.h4), h1: jig(a.h1), m15: jig(a.m15).slice(0, a.m15.length - cut) };
}

function cases() {
  const out = [];
  for (const [name, make] of Object.entries(bases)) {
    out.push([name, make()]);
    out.push([name + ':sell', mirror(make())]);
    const r = rng(1000 + name.length);
    for (let i = 0; i < 60; i++) {
      out.push([`${name}:var${i}`, perturb(make(), r, [0.2, 0.5, 1, 2][i % 4])]);
      out.push([`${name}:sell:var${i}`, perturb(mirror(make()), r, [0.2, 0.5, 1, 2][i % 4])]);
    }
  }
  return out;
}

function summarize(res) {
  if (!res.hasSetup) return { setup: false, why: String(res.message || '').slice(0, 70) };
  const n = v => Math.round(v * 1e4) / 1e4;
  return { setup: true, direction: res.direction, category: res.category, grade: res.grade, entry: n(res.entry), stop: n(res.stopLoss), tp2: n(res.target2R), ratio: res.ratio };
}

function snapshot() {
  const out = {};
  for (const [name, data] of cases()) out[name] = summarize(analyze(data, 'Gold', NOW));
  return out;
}

const [cmd, file = path.join(__dirname, 'baseline.json')] = process.argv.slice(2);
if (require.main === module) {
  if (cmd === 'save') {
    const snap = snapshot();
    fs.writeFileSync(file, JSON.stringify(snap, null, 1));
    const found = Object.values(snap).filter(x => x.setup);
    const by = {}; for (const x of found) by[x.category] = (by[x.category] || 0) + 1;
    console.log(`saved ${Object.keys(snap).length} cases, ${found.length} setups`, by);
  } else if (cmd === 'compare') {
    const old = JSON.parse(fs.readFileSync(file, 'utf8')), now = snapshot();
    let same = 0; const logic = [], msg = [], mom = [];
    for (const k of Object.keys(old)) {
      const a = old[k], b = now[k];
      if (JSON.stringify(a) === JSON.stringify(b)) { same++; continue; }
      if (k.startsWith('momentum')) mom.push([k, a, b]);                       // momentum rules were changed on purpose
      else if (!a.setup && !b.setup) msg.push([k, a, b]);                      // same outcome, different wording
      else logic.push([k, a, b]);
    }
    const total = Object.keys(old).length;
    console.log(`${same} of ${total} unchanged | non-momentum: ${logic.length} logic changes, ${msg.length} message-only | momentum (rules changed on purpose): ${mom.length}`);
    const show = (t, l) => { if (l.length) console.log(t); for (const [k, a, b] of l) console.log(' ', k, '\n    before', JSON.stringify(a), '\n    after ', JSON.stringify(b)); };
    show('LOGIC CHANGES in non-momentum cases:', logic);
    show('Message-only changes:', msg);
    if (process.argv.includes('--momentum')) show('Momentum changes:', mom);
    process.exitCode = logic.length ? 1 : 0;
  } else console.log('usage: node test/baseline.js save|compare [file]');
}
module.exports = { cases, summarize, snapshot, NOW };
