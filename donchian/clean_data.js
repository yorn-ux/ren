#!/usr/bin/env node
// Clean-data retest for Donchian 1H v1. It changes no rule, parameter, cost or old file.
//   node donchian/clean_data.js OLD1.csv [OLD2.csv ...]
// 1. downloads XAU/USD 5m from Twelve Data into data/xauusd_5m_v2_clean/ (resumable; key read from .env, never printed)
// 2. compares it with the old files over the same period
// 3. reruns the frozen rules before/after only if the new data is materially cleaner
// Output goes to donchian/results_v2/. Nothing is interpolated, forward-filled or made up.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { loadCsv } = require('../backtest/lib');
const { resolve, costsFor } = require('../strategyConfig');
const { RULES, to1h, channel, marketHour, nextMarketHour, run } = require('./strategy');
const { stats } = require('./backtest');

const KEY = process.env.TWELVEDATA_API_KEY;
const ENDPOINT = 'https://api.twelvedata.com/time_series';
const PARAMS = { symbol: 'XAU/USD', interval: '5min', outputsize: '5000', timezone: 'UTC', order: 'ASC' };
const DIR = 'data/xauusd_5m_v2_clean', RAW = `${DIR}/raw`, OUT = 'donchian/results_v2';
const H = 3600, DAY = 86400, WINDOW = 14 * DAY, PAUSE = 8500, HOLE = 24;   // 14 days is at most 4032 candles, under the 5000 cap
const START = Date.UTC(2022, 0, 1) / 1000, LAST = Date.UTC(2027, 0, 1) / 1000;

const base = costsFor(resolve(), 'XAU/USD');
const ONE = { spread: base.spread, slippage: base.slippage, commission: base.commission || 0 };
const at = x => ({ spread: ONE.spread * x, slippage: ONE.slippage * x, commission: ONE.commission * x });
const LEVELS = [['0x', 0], ['1x', 1], ['1.5x', 1.5]];

const out = [];
const say = (s = '') => { console.log(s); out.push(s); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const scrub = s => String(s).split(KEY || '\u0000').join('<key>').replace(/apikey=[^&\s]+/g, 'apikey=<key>');
const iso = t => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
const stamp = t => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ');
const year = t => new Date(t * 1000).getUTCFullYear();
const sum = a => a.reduce((x, y) => x + y, 0);
const f = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : 'n/a');
const sg = (n, d = 2) => (n > 0 ? '+' : '') + f(n, d);
const col = (v, w = 9) => String(v).padStart(w);
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
const open5 = t => marketHour(Math.floor(t / H) * H);

// ---- download -------------------------------------------------------------------------------------------
function logRequest(entry) { fs.appendFileSync(`${DIR}/requests.log`, JSON.stringify(entry) + '\n'); }

// One request. Returns the candle list exactly as sent. Throws rather than returning a partial answer.
let lastCall = 0;
async function request(from, to, purpose) {
  const params = { ...PARAMS, start_date: stamp(from), end_date: stamp(to) };
  const url = `${ENDPOINT}?${new URLSearchParams({ ...params, apikey: KEY })}`;
  for (let attempt = 1, waits = 0; ;) {
    const wait = lastCall + PAUSE - Date.now(); if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    let j;
    try { j = await (await fetch(url)).json(); } catch (e) {
      logRequest({ at: new Date().toISOString(), purpose, ...params, result: 'network error', message: scrub(e.message) });
      if (attempt++ >= 6) throw new Error(`network failed 6 times for ${params.start_date}: ${scrub(e.message)}`);
      console.log(`  network error, trying again in ${attempt * 5}s`); await sleep(attempt * 5000); continue;
    }
    if (j.status === 'error') {
      const msg = scrub(j.message || 'unknown error');
      logRequest({ at: new Date().toISOString(), purpose, ...params, result: 'api error', code: j.code, message: msg });
      if (/for the day|daily/i.test(msg)) throw new Error(`Twelve Data daily limit reached. Run the same command again tomorrow; finished windows are kept. (${msg})`);
      if (j.code === 429 || /minute|current limit/i.test(msg)) { if (++waits > 10) throw new Error(`still rate limited: ${msg}`); console.log('  rate limit, waiting 65s'); await sleep(65000); continue; }
      if (/no data is available/i.test(msg)) return { values: [], meta: null };
      throw new Error(msg);
    }
    if (!Array.isArray(j.values)) throw new Error(`unexpected reply for ${params.start_date}`);
    logRequest({ at: new Date().toISOString(), purpose, ...params, result: 'ok', rows: j.values.length, first: j.values[0]?.datetime, last: j.values.at(-1)?.datetime });
    if (j.values.length >= 5000) throw new Error(`window ${params.start_date} hit the 5000 row cap, it may be cut off`);
    return { values: j.values, meta: j.meta || null };
  }
}

const timeOf = v => Date.parse(`${v.datetime.length === 10 ? `${v.datetime}T00:00:00` : v.datetime.replace(' ', 'T')}Z`) / 1000;

async function download() {
  const done = `${DIR}/download.json`;
  if (fs.existsSync(done)) { console.log(`${DIR} already downloaded: using it, not downloading again.`); return JSON.parse(fs.readFileSync(done, 'utf8')); }
  if (!KEY) throw new Error('TWELVEDATA_API_KEY is not set. Put it in the .env file in the Ren folder, then run again. Nothing was downloaded.');
  fs.mkdirSync(RAW, { recursive: true });
  // The end is fixed on the first run, so a resumed download covers the same period.
  const planFile = `${DIR}/plan.json`;
  if (!fs.existsSync(planFile)) fs.writeFileSync(planFile, JSON.stringify({ start: START, end: Math.min(LAST, Math.floor(Date.now() / 1000 / DAY) * DAY) }));
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  const windows = []; for (let t = plan.start; t < plan.end; t += WINDOW) windows.push([t, Math.min(t + WINDOW, plan.end) - 1]);
  console.log(`${windows.length} requests of 14 days each, about ${Math.ceil(windows.length * PAUSE / 60000)} minutes. Safe to stop and run again.`);
  for (const [i, [from, to]] of windows.entries()) {
    const file = `${RAW}/${stamp(from).slice(0, 10)}.json`;
    if (fs.existsSync(file)) continue;
    const reply = await request(from, to, 'download');
    fs.writeFileSync(file, JSON.stringify(reply));
    console.log(`  ${i + 1}/${windows.length}  ${stamp(from).slice(0, 10)} to ${stamp(to).slice(0, 10)}: ${reply.values.length} rows`);
  }
  // Merge the saved replies. Problems are counted here, before anything is removed.
  const rows = new Map(), info = { start: plan.start, end: plan.end, requests: windows.length, returned: 0, duplicates: 0, conflicting: 0, outOfOrder: 0, outsideWindow: 0, invalidOhlc: 0, emptyWindows: [] };
  for (const [from, to] of windows) {
    const { values, meta } = JSON.parse(fs.readFileSync(`${RAW}/${stamp(from).slice(0, 10)}.json`, 'utf8'));
    if (!values.length) info.emptyWindows.push(stamp(from).slice(0, 10));
    if (meta && !info.meta) info.meta = meta;
    let prev = -Infinity;
    for (const v of values) {
      const t = timeOf(v); info.returned++;
      if (t < prev) info.outOfOrder++; prev = t;
      if (t < from || t > to) info.outsideWindow++;
      const o = +v.open, h = +v.high, l = +v.low, c = +v.close;
      if (![o, h, l, c].every(Number.isFinite) || h < Math.max(o, l, c) || l > Math.min(o, h, c)) info.invalidOhlc++;
      const line = `${new Date(t * 1000).toISOString()},${v.open},${v.high},${v.low},${v.close}`;
      if (rows.has(t)) { info.duplicates++; if (rows.get(t) !== line) info.conflicting++; } else rows.set(t, line);
    }
  }
  if (!rows.size) throw new Error('Twelve Data returned no candles at all');
  info.files = []; info.rowsPerYear = {};
  for (let y = 2022; y <= year(plan.end - 1); y++) {
    const lines = [...rows.keys()].filter(t => year(t) === y).sort((a, b) => a - b).map(t => rows.get(t));
    if (!lines.length) continue;
    const file = `${DIR}/XAUUSD_M5_${y}.csv`;
    fs.writeFileSync(file, 'time,open,high,low,close\n' + lines.join('\n') + '\n');
    info.files.push(file); info.rowsPerYear[y] = lines.length;
  }
  fs.writeFileSync(done, JSON.stringify(info, null, 1));
  return info;
}

// ---- reading and measuring ------------------------------------------------------------------------------
// Own reader, so row-level problems are counted as they are in the files.
function inspect(files) {
  const map = new Map(), per = {};
  const Y = y => per[y] || (per[y] = { rows: 0, closed: 0, duplicates: 0, outOfOrder: 0, invalid: 0 });
  for (const file of files) {
    let prev = -Infinity;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(1)) {
      const p = line.split(','), t = Date.parse(p[0]) / 1000, [o, h, l, c] = p.slice(1, 5).map(Number);
      if (!Number.isFinite(t)) continue;
      const s = Y(year(t)); s.rows++;
      if (t < prev) s.outOfOrder++; prev = t;
      if (![o, h, l, c].every(Number.isFinite) || h < Math.max(o, l, c) || l > Math.min(o, h, c)) s.invalid++;
      if (map.has(t)) s.duplicates++;
      if (!open5(t)) s.closed++;
      map.set(t, [o, h, l, c]);
    }
  }
  return { map, per };
}

// Same loading path as the backtest.
function load(files) {
  const byTime = new Map();
  for (const file of files) for (const c of loadCsv(file).candles) byTime.set(c.t, c);
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

// A hole is more than 2 hours of MARKET-OPEN time with no 5m candle (same definition as audit.js).
function holesIn(present, from, to) {
  const holes = []; let cur = null;
  const flush = () => { if (cur && cur.n > HOLE) holes.push(cur); cur = null; };
  for (let t = from; t <= to; t += 300) {
    if (!open5(t)) continue;
    if (present.has(t)) flush(); else if (cur) { cur.n++; cur.to = t + 300; } else cur = { from: t, to: t + 300, n: 1 };
  }
  flush();
  return holes;
}
const missingSlots = (present, from, to) => { const list = []; for (let t = from; t < to; t += 300) if (open5(t) && !present.has(t)) list.push(t); return list; };

// Holidays on which gold usually closes early or shuts. A label, not proof.
function holiday(t) {
  const d = new Date(t * 1000), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate(), wd = d.getUTCDay(), nth = Math.ceil(day / 7);
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7, n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  const goodFriday = Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1 - 2);
  if (Math.abs(Date.UTC(y, m - 1, day) - goodFriday) === 0) return 'Good Friday';
  if ((m === 12 && (day >= 24 && day <= 26 || day === 31)) || (m === 1 && day <= 2)) return 'Christmas/New Year';
  if (m === 1 && wd === 1 && nth === 3) return 'US MLK Day';
  if (m === 2 && wd === 1 && nth === 3) return 'US Presidents Day';
  if (m === 5 && wd === 1 && day >= 25) return 'US Memorial Day';
  if (m === 6 && (day === 19 || day === 20 && wd === 1)) return 'US Juneteenth';
  if (m === 7 && (day >= 3 && day <= 5)) return 'US Independence Day';
  if (m === 9 && wd === 1 && nth === 1) return 'US Labor Day';
  if (m === 11 && (wd === 4 && nth === 4 || wd === 5 && day >= 23 && day <= 29)) return 'US Thanksgiving';
  return '';
}

// ---- strategy side ---------------------------------------------------------------------------------------
const runsFor = candles => new Map(LEVELS.map(([k, x]) => [k, run(candles, at(x))]));
const closedOf = r => r.trades.filter(t => t.exitReason !== 'open_at_end');
const weeks = candles => new Set(candles.map(c => Math.floor((c.t - 3 * DAY) / (7 * DAY)))).size;

// Holds one already-open trade (same fill, same stop) through other candles, using the frozen exit rules.
function replay(candles, trade) {
  const long = trade.direction === 'LONG', s = ONE.spread, p = ONE.slippage;
  const first = candles.findIndex(c => c.t >= trade.entryTime);
  const done = (price, time, reason) => ({ exitTime: time, exitReason: reason, exitPrice: price, netR: ((long ? price - trade.entryPrice : trade.entryPrice - price) - ONE.commission) / trade.risk });
  let exitNext = false;
  for (let i = first; i >= 0 && i < candles.length; i++) {
    const c = candles[i], gapped = long ? c.open <= trade.stop : c.open + s >= trade.stop;
    if (exitNext || gapped) return done(long ? c.open - p : c.open + s + p, c.t, gapped ? 'stop' : 'channel_exit');
    if (long ? c.low <= trade.stop : c.high + s >= trade.stop) return done(long ? trade.stop - p : trade.stop + p, c.t + H, 'stop');
    const ch = channel(candles, i, RULES.exitPeriod);
    if (ch && (long ? c.close < ch.lower : c.close > ch.upper)) exitNext = true;
  }
  const c = candles.at(-1);
  return done(long ? c.close - p : c.close + s + p, c.t + H, 'open_at_end');
}

// ---- report ----------------------------------------------------------------------------------------------
async function main(oldFiles) {
  if (!oldFiles.length) { console.error('Usage: node donchian/clean_data.js OLD1.csv [OLD2.csv ...]'); process.exit(2); }
  for (const file of oldFiles) {
    if (!fs.existsSync(file)) throw new Error(`old file not found: ${file}`);
    if (path.resolve(file).startsWith(path.resolve(DIR))) throw new Error(`${file} is in the new data folder; give the OLD files`);
  }
  const oldHashes = oldFiles.map(sha);
  const info = await download();

  const oldI = inspect(oldFiles), newI = inspect(info.files);
  const oldFive = load(oldFiles), from = oldFive[0].t, to = oldFive.at(-1).t;
  if (year(from) < 2022) throw new Error('old files start before 2022; unseen years are not to be run');
  const allNew = load(info.files), newFive = allNew.filter(c => c.t >= from && c.t <= to);
  const oldHas = new Set(oldFive.map(c => c.t)), newHas = new Set(newFive.map(c => c.t));
  const years = [...new Set(oldFive.map(c => year(c.t)))];
  const oldHoles = holesIn(oldHas, from, to), newHoles = holesIn(newHas, from, to);

  say('DONCHIAN 1H - CLEAN DATA RETEST. EXPLORATORY: same 2022-2026 period already seen. Not proof of an edge.');
  say(`Compared period (the old files' period): ${iso(from)} to ${iso(to)} UTC.`);

  say('\nTASK 1 - DOWNLOAD');
  say(`Endpoint ${ENDPOINT}`);
  say(`Parameters ${Object.entries(PARAMS).map(([k, v]) => `${k}=${v}`).join(' ')} start_date/end_date per request (key not shown)`);
  say(`Requested ${iso(info.start)} to ${iso(info.end)} UTC in ${info.requests} windows of 14 days. Each request and its row count: ${DIR}/requests.log`);
  say(`Rows returned ${info.returned}; per year saved: ${Object.entries(info.rowsPerYear).map(([y, n]) => `${y} ${n}`).join(', ')}`);
  say(`Raw replies: duplicate timestamps ${info.duplicates} (with different prices ${info.conflicting}), out of order ${info.outOfOrder}, invalid OHLC ${info.invalidOhlc}, outside requested window ${info.outsideWindow}, empty windows ${info.emptyWindows.join(' ') || 'none'}`);
  if (info.meta) say(`Reply meta: ${JSON.stringify(info.meta)}`);
  say(`New candles after the old period, not used here: ${allNew.filter(c => c.t > to).length}`);

  say('\nTASK 2 - OLD vs NEW (market-open rows only for missing/holes; weekends and the 17:00 New York pause excluded)');
  say('  year   file rows old/new   closed-hour rows old/new   missing 5m old/new     holes>2h old/new   longest hole (market h) old/new');
  for (const y of years) {
    const a = Math.max(from, Date.UTC(y, 0, 1) / 1000), b = Math.min(to + 300, Date.UTC(y + 1, 0, 1) / 1000);
    const o = oldI.per[y] || {}, n = newI.per[y] || {};
    const oh = oldHoles.filter(h => year(h.from) === y), nh = newHoles.filter(h => year(h.from) === y);
    const longest = l => f(Math.max(0, ...l.map(h => h.n)) / 12, 1);
    say(`  ${y}  ${col(o.rows || 0)} /${col(n.rows || 0)}  ${col(o.closed || 0, 11)} /${col(n.closed || 0)}  ${col(missingSlots(oldHas, a, b).length, 10)} /${col(missingSlots(newHas, a, b).length, 7)}  ${col(oh.length, 9)} /${col(nh.length, 4)}  ${col(longest(oh), 16)} /${col(longest(nh), 6)}`);
  }
  const missOld = missingSlots(oldHas, from, to + 300).length, missNew = missingSlots(newHas, from, to + 300).length;
  const inHoles = l => sum(l.map(h => h.n));
  say(`  TOTAL missing 5m ${missOld} / ${missNew}; holes ${oldHoles.length} / ${newHoles.length}; candles inside holes ${inHoles(oldHoles)} / ${inHoles(newHoles)}`);
  say('  File problems  year  duplicates old/new  out-of-order old/new  invalid OHLC old/new   (new files are written sorted and deduplicated: see raw replies above)');
  for (const y of years) { const o = oldI.per[y] || {}, n = newI.per[y] || {}; say(`                 ${y}  ${col(o.duplicates || 0, 8)} /${col(n.duplicates || 0, 4)}  ${col(o.outOfOrder || 0, 12)} /${col(n.outOfOrder || 0, 4)}  ${col(o.invalid || 0, 12)} /${col(n.invalid || 0, 4)}`); }

  const aprFrom = Date.UTC(2025, 3, 14) / 1000, aprTo = Date.UTC(2025, 3, 18) / 1000;
  const april = oldHoles.filter(h => h.from < aprTo && h.to > aprFrom);
  say('\n  THE 2025-04-14 to 2025-04-17 HOLE');
  if (!april.length) say('  No such hole found in the old files.');
  for (const h of april) {
    const gone = missingSlots(oldHas, h.from, h.to), filled = gone.filter(t => newHas.has(t)).length;
    say(`  ${iso(h.from)} -> ${iso(h.to)}: missing in old ${gone.length}; now present ${filled}; still missing ${gone.length - filled}. Filled: ${filled === gone.length ? 'YES' : filled ? 'PARTLY' : 'NO'}.`);
  }

  // Price differences on timestamps both datasets have, market hours only.
  let overlap = 0, differ = 0, biggest = null; const byYear = {}, sizes = { 'up to 0.05': 0, '0.05-0.30': 0, '0.30-1': 0, '1-5': 0, 'over 5': 0 };
  for (const [t, o] of oldI.map) {
    const n = newI.map.get(t); if (!n || !open5(t)) continue;
    overlap++;
    const d = o.map((v, i) => Math.abs(v - n[i])), m = Math.max(...d);
    if (m < 1e-9) continue;
    differ++; byYear[year(t)] = (byYear[year(t)] || 0) + 1;
    sizes[m <= 0.05 ? 'up to 0.05' : m <= 0.3 ? '0.05-0.30' : m <= 1 ? '0.30-1' : m <= 5 ? '1-5' : 'over 5']++;
    if (!biggest || m > biggest.m) biggest = { m, t, o, n };
  }
  say(`\n  Overlapping timestamps ${overlap}; rows where OHLC differs ${differ} (${f(differ / overlap * 100)}%).`);
  if (differ) {
    say(`  By year: ${Object.entries(byYear).map(([y, n]) => `${y} ${n}`).join(', ')}. By largest difference in the row: ${Object.entries(sizes).map(([k, n]) => `${k}: ${n}`).join(', ')}.`);
    say(`  Largest ${f(biggest.m, 4)} at ${iso(biggest.t)}: old O/H/L/C ${biggest.o.join('/')}  new ${biggest.n.join('/')}`);
    say('  PRICES CHANGED. Any before/after difference below mixes filled holes with revised prices.');
  }
  const gained = [...newHas].filter(t => !oldHas.has(t) && open5(t)).length, lost = [...oldHas].filter(t => !newHas.has(t) && open5(t)).length;
  say(`  Market-open candles only in new: ${gained}. Only in old (absent from the new download): ${lost}.`);

  // Fixed before seeing any result.
  const cleaner = newHoles.length <= oldHoles.length / 2 || inHoles(newHoles) <= inHoles(oldHoles) / 2;
  say(`\n  "Materially cleaner" = holes, or candles inside holes, at least halved. Result: ${cleaner ? 'YES, rerun the frozen rules' : 'NO, stop after this comparison'}.`);

  fs.mkdirSync(OUT, { recursive: true });
  if (cleaner) retest(to1h(oldFive), to1h(newFive), oldHas, newHas, oldHoles, newHoles);
  await remainingHoles(newHoles, oldHas, cleaner);

  say('\nOLD FILES UNCHANGED');
  for (const [i, file] of oldFiles.entries()) say(`  ${file}  sha256 ${oldHashes[i]} -> ${sha(file)}${oldHashes[i] === sha(file) ? '' : '  CHANGED'}`);
  for (const file of info.files) say(`  new ${file}  sha256 ${sha(file)}`);
  fs.writeFileSync(`${OUT}/report.txt`, out.join('\n') + '\n');
  console.log(`\nSaved ${OUT}/report.txt. donchian/results/ was not touched.`);
}

function retest(oldC, newC, oldHas, newHas, oldHoles, newHoles) {
  const before = runsFor(oldC), after = runsFor(newC);
  const pair = (a, b, d = 2) => `${col(f(a, d))} -> ${String(f(b, d)).padEnd(9)}`;
  say('\nTASK 3 - SAME FROZEN RULES, SAME COSTS (before -> after). EXPLORATORY, not proof of edge.');
  say(`Rules entry ${RULES.entryPeriod}, exit ${RULES.exitPeriod}, ATR ${RULES.atrPeriod} x ${RULES.atrMultiple}; spread ${ONE.spread}, slippage ${ONE.slippage} (assumed). 1H candles ${oldC.length} -> ${newC.length}.`);
  for (const [k] of LEVELS) {
    const a = stats(before.get(k).trades), b = stats(after.get(k).trades);
    say(`\n  ${k} costs`);
    for (const [label, x, y, d] of [['trades', a.n, b.n, 0], ['trades/week', a.n / weeks(oldC), b.n / weeks(newC), 2], ['win %', a.winRate, b.winRate, 1], ['net R', a.net, b.net, 2], ['expectancy R', a.exp, b.exp, 3], ['profit factor', a.pf, b.pf, 2], ['max drawdown R', a.dd, b.dd, 2]]) say(`    ${label.padEnd(16)} ${pair(x, y, d)}`);
    say(`    PF mark 1.20: before ${a.pf >= 1.2 ? 'met' : 'NOT met'}, after ${b.pf >= 1.2 ? 'met' : 'NOT met'}`);
  }
  const A = closedOf(before.get('1x')), B = closedOf(after.get('1x'));
  const years = [...new Set(oldC.map(c => year(c.t)))];
  say('\n  Long vs short and net R by year at 1x (trades and net R, before -> after)');
  say('  year     side     trades            net R');
  for (const y of [...years, 'TOTAL']) for (const side of ['BOTH', 'LONG', 'SHORT']) {
    const pick = l => l.filter(t => (y === 'TOTAL' || year(t.entryTime) === y) && (side === 'BOTH' || t.direction === side));
    say(`  ${String(y).padEnd(7)}  ${side.padEnd(5)} ${col(pick(A).length, 5)} -> ${String(pick(B).length).padEnd(5)} ${pair(sum(pick(A).map(t => t.netR)), sum(pick(B).map(t => t.netR)))}`);
  }
  say('\n  Net R by year at 0x and 1.5x (before -> after)');
  for (const y of years) say(`  ${y}  ${['0x', '1.5x'].map(k => { const net = r => sum(closedOf(r.get(k)).filter(t => year(t.entryTime) === y).map(t => t.netR)); return `${k} ${pair(net(before), net(after))}`; }).join('   ')}`);

  // The trades that sat across an old hole.
  const crossing = (trades, holes) => trades.filter(t => holes.some(h => h.from < t.exitTime && h.to > t.entryTime));
  const during = crossing(A, oldHoles);
  const check = A.filter(t => { const r = replay(oldC, t); return r.exitTime !== t.exitTime || Math.abs(r.netR - t.netR) > 1e-9; }).length;
  say(`\n  OLD TRADES THAT CROSSED A HOLE: ${during.length}, old net ${sg(sum(during.map(t => t.netR)))}R.`);
  say(`  "Replay" holds the old trade (same fill, same stop) through the new candles with the frozen exits. "New run" is what the full rerun did at that entry time.`);
  say(`  Self-check, replay on old data reproduces the old exits: ${check ? `NO, ${check} differ - do not rely on the replay column` : 'yes, all trades'}.`);
  const byEntry = new Map(after.get('1x').trades.map(t => [`${t.direction}|${t.entryTime}`, t]));
  const lines = [], rows = ['entry_time,direction,entry,stop,old_exit_time,old_reason,old_net_r,replay_exit_time,replay_reason,replay_net_r,new_run_same_entry,new_run_entry,new_run_stop,new_run_exit_time,new_run_reason,new_run_net_r'];
  let replayNet = 0, stopsHit = 0, gone = 0;
  for (const t of during) {
    const r = replay(newC, t), n = byEntry.get(`${t.direction}|${t.entryTime}`);
    replayNet += r.netR; if (r.exitReason === 'stop') stopsHit++; if (!n) gone++;
    const text = [`  ${iso(t.entryTime)} ${t.direction.padEnd(5)} entry ${f(t.entryPrice)} stop ${f(t.stop)} | old ${iso(t.exitTime)} ${t.exitReason} ${sg(t.netR)}R`,
      `      replay ${iso(r.exitTime)} ${r.exitReason} ${sg(r.netR)}R${r.exitReason === 'stop' ? '  << STOP HIT in new data' : ''}`,
      n ? `      new run: same entry time, fill ${f(n.entryPrice)} stop ${f(n.stop)}, exit ${iso(n.exitTime)} ${n.exitReason} ${sg(n.netR)}R` : '      new run: no trade with this entry (different signal or already in another position)'];
    lines.push(...text);
    rows.push([iso(t.entryTime), t.direction, f(t.entryPrice), f(t.stop), iso(t.exitTime), t.exitReason, f(t.netR, 4), iso(r.exitTime), r.exitReason, f(r.netR, 4), n ? 'yes' : 'no', n ? f(n.entryPrice) : '', n ? f(n.stop) : '', n ? iso(n.exitTime) : '', n ? n.exitReason : '', n ? f(n.netR, 4) : ''].join(','));
  }
  lines.forEach(say);
  say(`  Replay total ${sg(replayNet)}R against old ${sg(sum(during.map(t => t.netR)))}R; stop hit in ${stopsHit} of ${during.length}; entries absent from the new run: ${gone}.`);

  const april = A.find(t => iso(t.entryTime) === '2025-04-09 07:00' && t.direction === 'LONG');
  say('\n  THE 2025-04-09 07:00 LONG');
  if (!april) say('  Not found in the run on the old files.');
  else {
    const r = replay(newC, april), n = byEntry.get(`LONG|${april.entryTime}`);
    const c = newC.find(k => k.t === april.entryTime);
    const gaps = has => missingSlots(has, april.entryTime, april.exitTime).length;
    say(`  missing 5m candles between old entry and old exit: old ${gaps(oldHas)}, new ${gaps(newHas)}`);
    say(`  old: entry ${f(april.entryPrice)} stop ${f(april.stop)}, ${april.exitReason} ${iso(april.exitTime)}, ${sg(april.netR)}R`);
    say(`  entry candle open in new data: ${c ? `${f(c.open)} (old ${f(april.rawEntry)})` : 'missing'}`);
    say(`  replay on new data: stop hit ${r.exitReason === 'stop' ? 'YES' : 'no'}; exit ${iso(r.exitTime)} ${r.exitReason} at ${f(r.exitPrice)}, ${sg(r.netR)}R`);
    say(n ? `  new run: same entry ${Math.abs(n.entryPrice - april.entryPrice) < 0.005 ? 'and same fill' : `time, fill ${f(n.entryPrice)}`}; ${n.exitReason} ${iso(n.exitTime)}, ${sg(n.netR)}R` : '  new run: no long entered at that time');
  }

  const left = crossing(B, newHoles);
  say(`\n  Trades in the NEW run still crossing a hole: ${left.length} of ${B.length}, net ${sg(sum(left.map(t => t.netR)))}R.`);
  for (const t of left) say(`    ${iso(t.entryTime)} ${t.direction.padEnd(5)} to ${iso(t.exitTime)} ${t.exitReason} ${sg(t.netR)}R`);

  const csv = list => ['direction,entry_time,entry_price,stop,exit_time,exit_price,exit_reason,net_r', ...list.map(t => [t.direction, iso(t.entryTime), f(t.entryPrice), f(t.stop), iso(t.exitTime), f(t.exitPrice), t.exitReason, f(t.netR, 4)].join(','))].join('\n') + '\n';
  fs.writeFileSync(`${OUT}/trades_old_data.csv`, csv(before.get('1x').trades));
  fs.writeFileSync(`${OUT}/trades_new_data.csv`, csv(after.get('1x').trades));
  fs.writeFileSync(`${OUT}/hole_crossing_trades.csv`, rows.join('\n') + '\n');
}

// Every hole left in the new data is asked for again on its own, to tell a source gap from a failed download.
async function remainingHoles(holes, oldHas, cleaner) {
  say(`\n${cleaner ? 'REMAINING HOLES' : 'TASK 4 - REMAINING HOLES'} over 2 market hours in the new data: ${holes.length}. No hole rule has been applied.`);
  if (!holes.length) return;
  console.log(`Re-requesting each hole to check it (about ${Math.ceil(holes.length * PAUSE / 60000)} minutes)...`);
  const cacheFile = `${DIR}/hole_checks.json`;
  const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};
  const count = { source: 0, download: 0, unchecked: 0 };
  for (const h of holes) {
    const id = `${h.from}-${h.to}`;
    if (!(id in cache) && KEY) {
      try {
        const got = [];
        for (let a = h.from; a < h.to; a += WINDOW) got.push(...(await request(a, Math.min(a + WINDOW, h.to) - 1, 'hole check')).values);
        cache[id] = got.map(timeOf).filter(t => t >= h.from && t < h.to && open5(t)).length;
        fs.writeFileSync(cacheFile, JSON.stringify(cache));
      } catch (e) { console.log(`  hole check failed: ${scrub(e.message)}`); }
    }
    const got = cache[id];
    const verdict = got === undefined ? (count.unchecked++, 'NOT CHECKED')
      : got === 0 ? (count.source++, 'asked again: 0 candles (not in the source)')
      : (count.download++, `asked again: ${got} of ${h.n} candles returned (DOWNLOAD FAILURE, not added to the data)`);
    const day = holiday(h.from) || holiday(h.to - 1);
    const alsoOld = missingSlots(oldHas, h.from, h.to).length;
    say(`  ${iso(h.from)} -> ${iso(h.to)}  ${f(h.n / 12, 1)} market h | ${verdict}${day ? ` | ${day}: a closure is possible` : ''} | missing in old too: ${alsoOld}/${h.n}`);
  }
  say(`  Summary: absent from the source ${count.source}, download failures ${count.download}, not checked ${count.unchecked}.`);
  say('  "Not in the source" means Twelve Data returns nothing for that time. It cannot show by itself whether the market was shut;');
  say('  a holiday label makes a closure possible, and a hole on an ordinary weekday points to a gap in the source.');
}

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error('stopped:', scrub(e.message)); process.exit(1); });
module.exports = { holesIn, replay, holiday, inspect, main };
