#!/usr/bin/env node
// Data-quality audit of a 15m CSV, independent of the loader: ordering, duplicates, OHLC validity, flat candles, and EVERY gap
// classified (weekend, holiday, daily break, other). Nothing is filled in and nothing is hidden.
//   node backtest/dataaudit.js data/XAUUSD_M15.csv [--symbol XAU/USD] [--out backtest/out-audit]
const fs = require('fs');
const path = require('path');
const file = process.argv[2];
if (!file) { console.error('Usage: node backtest/dataaudit.js file.csv [--symbol X] [--out dir]'); process.exit(2); }
const opt = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
const sep = lines[0].includes(';') ? ';' : lines[0].includes('\t') ? '\t' : ',';
const head = lines[0].split(sep).map(x => x.trim().toLowerCase());
const ix = n => head.findIndex(h => h === n || (n === 'time' && ['datetime', 'date', 'timestamp'].includes(h)));
const I = { t: ix('time'), o: head.indexOf('open'), h: head.indexOf('high'), l: head.indexOf('low'), c: head.indexOf('close') };
const parse = s => { const x = String(s).trim(); const d = /^\d+$/.test(x) ? +x * (x.length > 11 ? 1 : 1000) : Date.parse(x.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(x) ? '' : 'Z')); return d / 1000; };
const rows = lines.slice(1).map((l, n) => { const p = l.split(sep); return { n, t: parse(p[I.t]), o: +p[I.o], h: +p[I.h], l: +p[I.l], c: +p[I.c] }; });
const bad = rows.filter(r => !Number.isFinite(r.t) || ![r.o, r.h, r.l, r.c].every(Number.isFinite));
const ok = rows.filter(r => !bad.includes(r));
let outOfOrder = 0, dups = 0, notQuarter = 0; for (let i = 1; i < ok.length; i++) { if (ok[i].t < ok[i - 1].t) outOfOrder++; if (ok[i].t === ok[i - 1].t) dups++; }
for (const r of ok) if (r.t % 900) notQuarter++;
const sorted = [...ok].sort((a, b) => a.t - b.t).filter((r, i, a) => !i || r.t !== a[i - 1].t);
const invalid = sorted.filter(r => r.h < Math.max(r.o, r.c, r.l) || r.l > Math.min(r.o, r.c, r.h)).length;
const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const closedNY = r => { const p = Object.fromEntries(NY.formatToParts(new Date(r.t * 1000)).map(x => [x.type, x.value])); const day = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday], m = +p.hour * 60 + +p.minute; return day === 6 || (day === 0 && m < 1020) || (day === 5 && m >= 1020); };
const fillerRows = sorted.filter(closedNY).length;
const all = sorted.slice(); sorted.splice(0, sorted.length, ...all.filter(r => !closedNY(r)));
const flat = sorted.filter(r => r.h === r.l).length;
const iso = t => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
// Easter (Western) for Good Friday / Easter Monday
const easter = y => { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1; return Date.UTC(y, mo - 1, da) / 1000; };
const holidayDay = t => { const d = new Date(t * 1000), y = d.getUTCFullYear(), md = `${d.getUTCMonth() + 1}-${d.getUTCDate()}`; const e = easter(y), day = Math.floor(t / 86400) * 86400;
  if (['12-24', '12-25', '12-26', '12-31', '1-1', '1-2'].includes(md)) return 'year-end holiday'; if (day === e - 2 * 86400) return 'Good Friday'; if (day === e + 86400) return 'Easter Monday'; return null; };
const dow = t => new Date(t * 1000).getUTCDay();
const gaps = [], cls = {};
for (let i = 1; i < sorted.length; i++) {
  const a = sorted[i - 1].t, b = sorted[i].t, sec = b - a; if (sec <= 900) continue;
  const mins = sec / 60; let kind;
  if (dow(a) === 5 && (dow(b) === 0 || dow(b) === 1) && mins >= 40 * 60 && mins <= 56 * 60) kind = 'normal weekend close';
  else if (mins <= 130 && new Date(a * 1000).getUTCHours() >= 20 && new Date(b * 1000).getUTCHours() <= 23) kind = 'daily break (about 22:00-23:00 UTC)';
  else if (holidayDay(a) || holidayDay(b) || holidayDay(a + sec / 2)) kind = 'holiday closure: ' + (holidayDay(a) || holidayDay(b) || holidayDay(a + sec / 2));
  else if (mins <= 60) kind = 'short gap (under 1h, a few missing candles)';
  else kind = 'UNEXPLAINED';
  cls[kind] = (cls[kind] || 0) + 1; gaps.push({ from: iso(a), to: iso(b), minutes: Math.round(mins), missingCandles: Math.round(sec / 900) - 1, kind });
}
const unexplained = gaps.filter(g => g.kind === 'UNEXPLAINED');
const L = [`# Data audit: ${file}`, '', `- Rows: ${rows.length}; unreadable: ${bad.length}; out of time order in the file: ${outOfOrder}; duplicate timestamps: ${dups}; timestamps not on a 15-minute boundary: ${notQuarter}; invalid OHLC (high/low inconsistent): ${invalid}; flat candles (high = low): ${flat} (${(flat / sorted.length * 100).toFixed(2)}%).`,
  `- Candles inside the weekend closure (Fri 17:00 to Sun 17:00 New York; provider filler, dropped by the backtester): ${fillerRows}.
- Range (UTC): ${iso(sorted[0].t)} to ${iso(sorted.at(-1).t)}; ${sorted.length} candles.`,
  `- Timestamp convention check: weekly open candle hour (UTC), first candle after each weekend gap: ${JSON.stringify(sorted.reduce((m, r, i) => { if (i && r.t - sorted[i - 1].t > 36 * 3600) { const h = new Date(r.t * 1000).getUTCHours(); m[h] = (m[h] || 0) + 1; } return m; }, {}))} (21 and 22 are the expected Sunday openings in summer and winter; anything else suggests a timezone problem).`, '',
  '## Gaps (every one, classified; nothing is filled)', '', ...Object.entries(cls).map(([k, n]) => `- ${k}: ${n}`), '',
  `Unexplained gaps (${unexplained.length}): these are missing data, not market closures.`, '', '| From (UTC) | To (UTC) | Minutes | Missing candles |', '|---|---|---:|---:|', ...unexplained.map(g => `| ${g.from} | ${g.to} | ${g.minutes} | ${g.missingCandles} |`), '',
  'A trade that is open across an unexplained gap is exposed to a move the data cannot show; the replay uses only the candles that exist and does not invent any.', ''];
const out = opt('--out') || path.join(__dirname, 'out-audit'); fs.mkdirSync(out, { recursive: true });
const name = path.basename(file, '.csv');
fs.writeFileSync(path.join(out, `${name}-audit.md`), L.join('\n')); fs.writeFileSync(path.join(out, `${name}-gaps.json`), JSON.stringify(gaps, null, 1));
console.log(L.slice(0, 12).join('\n') + `\n\nFull audit: ${out}/${name}-audit.md`);
