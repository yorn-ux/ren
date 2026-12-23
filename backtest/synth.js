#!/usr/bin/env node
// Makes a RANDOM-WALK 15m CSV so the backtester can be smoke-tested. This is NOT market data and its results mean
// nothing. Usage: node backtest/synth.js out.csv [XAU|EUR] [days] [seed]
const fs = require('fs');
const [file, pair = 'XAU', days = '120', seedArg = '1'] = process.argv.slice(2);
let s = +seedArg || 1; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
let p = pair === 'EUR' ? 1.08 : 2000; const vol = pair === 'EUR' ? 0.00035 : 1.1; let drift = 0;
let t = Date.UTC(2025, 0, 6) / 1000; const rows = ['time,open,high,low,close'];
for (let i = 0; i < days * 96; i++, t += 900) {
  const d = new Date(t * 1000).getUTCDay(); if (d === 6 || d === 0) continue;
  if (i % 200 === 0) drift = gauss() * vol * 0.08;                         // slow trends so some trends exist
  const o = p, c = o + drift + gauss() * vol, hi = Math.max(o, c) + Math.abs(gauss()) * vol * 0.5, lo = Math.min(o, c) - Math.abs(gauss()) * vol * 0.5;
  const f = pair === 'EUR' ? 5 : 2; rows.push([new Date(t * 1000).toISOString().slice(0, 19) + 'Z', o.toFixed(f), hi.toFixed(f), lo.toFixed(f), c.toFixed(f)].join(',')); p = c;
}
fs.writeFileSync(file, rows.join('\n')); console.log(`wrote ${rows.length - 1} random 15m candles to ${file} (NOT real data)`);
