#!/usr/bin/env node
// Second-source check for Donchian 1H v1. It changes no rule, parameter, cost, old file or earlier result.
//   npm install --prefix data/tools --no-audit --no-fund dukascopy-node@1.52.0
//   node donchian/dukascopy_data.js OLD1.csv [OLD2.csv ...]          (the Twelve Data files)
// Downloads Dukascopy XAU/USD 5m BID candles into data/xauusd_5m_v3_dukascopy/ (resumable), compares, and reruns
// the frozen rules only if the gaps that matter are at least halved. Whole period from one source: nothing is patched.
const fs = require('fs');
const path = require('path');
const { loadCsv } = require('../backtest/lib');
const { resolve, costsFor } = require('../strategyConfig');
const { RULES, to1h, run } = require('./strategy');
const { stats } = require('./backtest');
const { holesIn, replay, holiday, inspect } = require('./clean_data');

const DIR = 'data/xauusd_5m_v3_dukascopy', OUT = 'donchian/results_duk', TOOL = 'data/tools/node_modules/dukascopy-node';
const H = 3600, DAY = 86400, WEEK = 7 * DAY;
const base = costsFor(resolve(), 'XAU/USD');
const ONE = { spread: base.spread, slippage: base.slippage, commission: base.commission || 0 };
const at = x => ({ spread: ONE.spread * x, slippage: ONE.slippage * x, commission: ONE.commission * x });
const LEVELS = [['0x', 0], ['1x', 1], ['1.5x', 1.5]];
// The four gaps on ordinary trading days found in the Twelve Data files (UTC).
const KNOWN = [['2022-11-17T23:00Z', '2022-11-18T03:00Z'], ['2023-05-21T22:00Z', '2023-05-22T05:55Z'], ['2024-01-05T15:15Z', '2024-01-05T19:25Z'], ['2025-04-14T10:10Z', '2025-04-17T04:00Z']]
  .map(g => g.map(x => Date.parse(x) / 1000));

const out = [];
const say = (s = '') => { console.log(s); out.push(s); };
const iso = t => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
const year = t => new Date(t * 1000).getUTCFullYear();
const sum = a => a.reduce((x, y) => x + y, 0);
const f = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : 'n/a');
const sg = (n, d = 2) => (n > 0 ? '+' : '') + f(n, d);
const col = (v, w = 9) => String(v).padStart(w);
const save = () => { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(`${OUT}/report.txt`, out.join('\n') + '\n'); console.log(`\nSaved ${OUT}/report.txt. Earlier data and results were not touched.`); };

function load(files) {
  const byTime = new Map();
  for (const file of files) for (const c of loadCsv(file).candles) byTime.set(c.t, c);
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

// One calendar month, saved only if every request for it succeeded.
async function month(lib, start) {
  const d = new Date(start * 1000), next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
  const name = d.toISOString().slice(0, 7), file = `${DIR}/months/${name}.json`;
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  let rows;
  try {
    rows = await lib.getHistoricalRates({
      instrument: 'xauusd', dates: { from: new Date(start * 1000), to: new Date(next * 1000) },
      timeframe: 'm5', priceType: 'bid', utcOffset: 0, volumes: false, format: 'array', ignoreFlats: true,
      batchSize: 5, pauseBetweenBatchesMs: 1500, retryCount: 4, pauseBetweenRetriesMs: 3000, failAfterRetryCount: true,
      wafMode: 'off', wafTokenCache: false,      // a bot check is not to be got around: the run stops instead
    });
  } catch (e) {
    const why = e.validationErrors ? JSON.stringify(e.validationErrors) : e.message;
    throw new Error(/Waf|AccessDenied/.test(e.constructor?.name || '')
      ? `Dukascopy refused the download or asked for a bot check (${why}). This script does not get around that. Send this message to Claude.`
      : `download of ${name} failed: ${why}. Run the same command again; finished months are kept.`);
  }
  fs.writeFileSync(file, JSON.stringify(rows));
  console.log(`  ${name}: ${rows.length} candles`);
  return rows;
}
const monthStart = t => { const d = new Date(t * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000; };
const inGap = (times, [a, b]) => { let n = 0; for (let t = a; t < b; t += 300) if (times.has(t)) n++; return n; };
const labelOf = h => { for (let t = h.from; t < h.to; t += H) { const l = holiday(t); if (l) return l; } return holiday(h.to - 1); };

async function main(oldFiles) {
  if (!oldFiles.length) { console.error('Usage: node donchian/dukascopy_data.js OLD1.csv [OLD2.csv ...]'); process.exit(2); }
  if (!fs.existsSync(TOOL)) throw new Error('The download tool is not installed. Run: npm install --prefix data/tools --no-audit --no-fund dukascopy-node@1.52.0');
  const lib = require(path.resolve(TOOL));
  const oldFive = load(oldFiles), from = oldFive[0].t, to = oldFive.at(-1).t;
  if (year(from) < 2022) throw new Error('old files start before 2022; unseen years are not to be run');
  const oldHas = new Set(oldFive.map(c => c.t));
  fs.mkdirSync(`${DIR}/months`, { recursive: true });

  say('DONCHIAN 1H - SECOND DATA SOURCE (Dukascopy bid). EXPLORATORY: same 2022-2026 period already seen. Not proof of an edge.');
  say(`Compared period: ${iso(from)} to ${iso(to)} UTC.`);

  // Step 1: the gaps that matter, before spending time on everything else.
  say('\n1. THE FOUR ORDINARY-DAY GAPS');
  console.log('Checking them first...');
  let wanted = 0, found = 0;
  for (const gap of KNOWN.filter(g => g[0] >= from && g[1] <= to + 300)) {
    const rows = await month(lib, monthStart(gap[0]));
    const times = new Set(rows.map(r => r[0] / 1000));
    let slots = 0; for (let t = gap[0]; t < gap[1]; t += 300) if (!oldHas.has(t)) slots++;
    const n = inGap(times, gap); wanted += slots; found += n;
    say(`  ${iso(gap[0])} -> ${iso(gap[1])}: Dukascopy has ${n} of ${slots} missing candles`);
  }
  if (wanted && found < wanted / 2) { say(`\n  Only ${found} of ${wanted} are there. STOPPED: this source does not fix the problem. Nothing was rerun.`); return save(); }

  // Step 2: the whole period.
  console.log('\nDownloading the whole period, a month at a time...');
  const rows = new Map();
  for (let m = monthStart(from); m <= to; m = monthStart(m + 32 * DAY)) for (const [ms, o, h, l, c] of await month(lib, m)) rows.set(ms / 1000, [o, h, l, c]);
  const files = [];
  for (let y = year(from); y <= year(to); y++) {
    const file = `${DIR}/XAUUSD_M5_${y}.csv`;
    const lines = [...rows.keys()].filter(t => t >= from && t <= to && year(t) === y).sort((a, b) => a - b).map(t => `${new Date(t * 1000).toISOString()},${rows.get(t).join(',')}`);
    fs.writeFileSync(file, 'time,open,high,low,close\n' + lines.join('\n') + '\n'); files.push(file);
  }
  const newFive = load(files), newHas = new Set(newFive.map(c => c.t));
  const oldI = inspect(oldFiles), newI = inspect(files);
  const oldHoles = holesIn(oldHas, from, to), newHoles = holesIn(newHas, from, to);
  const ordinary = l => l.filter(h => !labelOf(h)), candlesIn = l => sum(l.map(h => h.n));

  say('\n2. TWELVE DATA vs DUKASCOPY (holes = over 2 market hours with no candle)');
  say('  year     candles TD/Duk     holes all TD/Duk   holes on ordinary days TD/Duk   invalid OHLC Duk');
  const years = [...new Set(oldFive.map(c => year(c.t)))];
  for (const y of years) {
    const of = l => l.filter(h => year(h.from) === y);
    say(`  ${y}  ${col(oldFive.filter(c => year(c.t) === y).length)} /${col(newFive.filter(c => year(c.t) === y).length, 7)}  ${col(of(oldHoles).length, 8)} /${col(of(newHoles).length, 4)}  ${col(ordinary(of(oldHoles)).length, 18)} /${col(ordinary(of(newHoles)).length, 4)}  ${col(newI.per[y]?.invalid || 0, 16)}`);
  }
  say(`  Candles inside ordinary-day holes: Twelve Data ${candlesIn(ordinary(oldHoles))}, Dukascopy ${candlesIn(ordinary(newHoles))}.`);

  const diffs = [];
  for (const [t, o] of oldI.map) { const n = newI.map.get(t); if (n && oldHas.has(t)) diffs.push(Math.abs(o[3] - n[3])); }
  diffs.sort((a, b) => a - b);
  const q = p => diffs[Math.floor((diffs.length - 1) * p)];
  say(`  Close price difference on ${diffs.length} shared candles: median ${f(q(0.5), 3)}, 99th percentile ${f(q(0.99), 3)}, largest ${f(diffs.at(-1), 2)}. Different feeds differ; large values would point to a time or data error.`);
  say(`\n  Holes left in Dukascopy data: ${newHoles.length}`);
  for (const h of newHoles) say(`    ${iso(h.from)} -> ${iso(h.to)}  ${f(h.n / 12, 1)} market h  ${labelOf(h) || 'ORDINARY DAY'}`);

  // Fixed before seeing any result. Holiday closures exist in every source, so only ordinary-day holes count.
  const cleaner = candlesIn(ordinary(newHoles)) <= candlesIn(ordinary(oldHoles)) / 2;
  say(`\n  Cleaner = candles inside ordinary-day holes at least halved. Result: ${cleaner ? 'YES' : 'NO. Stopped, nothing rerun.'}`);
  if (!cleaner) return save();

  const oldC = to1h(oldFive), newC = to1h(newFive);
  const runs = c => new Map(LEVELS.map(([k, x]) => [k, run(c, at(x))]));
  const before = runs(oldC), after = runs(newC);
  const weeks = c => new Set(c.map(k => Math.floor((k.t - 3 * DAY) / WEEK))).size;
  const pair = (a, b, d = 2) => `${col(f(a, d))} -> ${String(f(b, d)).padEnd(9)}`;
  say('\n3. SAME FROZEN RULES, SAME COSTS (Twelve Data -> Dukascopy). EXPLORATORY.');
  say(`Rules entry ${RULES.entryPeriod}, exit ${RULES.exitPeriod}, ATR ${RULES.atrPeriod} x ${RULES.atrMultiple}; spread ${ONE.spread}, slippage ${ONE.slippage} (assumed). Dukascopy candles are bid, as the cost model assumes.`);
  for (const [k] of LEVELS) {
    const a = stats(before.get(k).trades), b = stats(after.get(k).trades);
    say(`\n  ${k} costs`);
    for (const [label, x, y, d] of [['trades', a.n, b.n, 0], ['trades/week', a.n / weeks(oldC), b.n / weeks(newC), 2], ['win %', a.winRate, b.winRate, 1], ['net R', a.net, b.net, 2], ['expectancy R', a.exp, b.exp, 3], ['profit factor', a.pf, b.pf, 2], ['max drawdown R', a.dd, b.dd, 2]]) say(`    ${label.padEnd(16)} ${pair(x, y, d)}`);
    say(`    PF mark 1.20: Twelve Data ${a.pf >= 1.2 ? 'met' : 'NOT met'}, Dukascopy ${b.pf >= 1.2 ? 'met' : 'NOT met'}`);
  }
  const closed = r => r.trades.filter(t => t.exitReason !== 'open_at_end');
  const A = closed(before.get('1x')), B = closed(after.get('1x'));
  say('\n  By year and side at 1x (trades and net R)');
  for (const y of [...years, 'TOTAL']) for (const side of ['BOTH', 'LONG', 'SHORT']) {
    const pick = l => l.filter(t => (y === 'TOTAL' || year(t.entryTime) === y) && (side === 'BOTH' || t.direction === side));
    say(`  ${String(y).padEnd(6)} ${side.padEnd(5)} ${col(pick(A).length, 5)} -> ${String(pick(B).length).padEnd(5)} ${pair(sum(pick(A).map(t => t.netR)), sum(pick(B).map(t => t.netR)))}`);
  }
  const best = [...B].sort((a, b) => b.netR - a.netR);
  say(`\n  Dukascopy 1x without the 10 largest winners: ${sg(sum(best.slice(10).map(t => t.netR)))}R.`);

  const april = A.find(t => t.direction === 'LONG' && iso(t.entryTime) === '2025-04-09 07:00');
  if (april) {
    const r = replay(newC, april);
    say(`\n  THE 2025-04-09 LONG (old ${sg(april.netR)}R). Same fill and stop held through Dukascopy candles: ${r.exitReason} ${iso(r.exitTime)}, ${sg(r.netR)}R. Stop hit: ${r.exitReason === 'stop' ? 'YES' : 'no'}.`);
  }
  const crossing = B.filter(t => newHoles.some(h => h.from < t.exitTime && h.to > t.entryTime));
  say(`  Dukascopy trades crossing a remaining hole: ${crossing.length} of ${B.length}, net ${sg(sum(crossing.map(t => t.netR)))}R.`);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(`${OUT}/trades.csv`, ['direction,entry_time,entry_price,stop,exit_time,exit_price,exit_reason,net_r', ...after.get('1x').trades.map(t => [t.direction, iso(t.entryTime), f(t.entryPrice), f(t.stop), iso(t.exitTime), f(t.exitPrice), t.exitReason, f(t.netR, 4)].join(','))].join('\n') + '\n');
  save();
}

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error('stopped:', e.message); process.exit(1); });
