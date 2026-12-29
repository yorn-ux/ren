#!/usr/bin/env node
// CRT + TBS backtest, Gold only.   node crt-tbs/backtest.js FILE.csv [MORE.csv ...] [--trades out.csv] [--spread 0.30] [--slippage 0.10]
// Files are 5m or 15m candles (time,open,high,low,close, UTC, stamped at the open). Give all years together so the
// 14-day average carries over from one year to the next.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadCsv } = require('../backtest/lib');                   // shared, read only
const { resolve, costsFor } = require('../strategyConfig');       // shared, read only
const { summarize } = require('../research/stats');               // shared, read only
const { RULES, to15m, run } = require('./strategy');

const SEEN = ['2022', '2023', '2024', '2025', '2026'];
const LEVELS = [['0x', 0], ['1x', 1], ['1.5x', 1.5]];
const scale = (c, x) => ({ spread: c.spread * x, slippage: c.slippage * x, commission: (c.commission || 0) * x });
const num = (n, d = 2) => (n === null || n === undefined || Number.isNaN(n) ? 'n/a' : n.toFixed(d));
const signed = (n, d = 2) => (n > 0 ? '+' : '') + num(n, d);
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

function backtest(candles, assumed) {
  const results = Object.fromEntries(LEVELS.map(([name, x]) => [name, run(candles, scale(assumed, x), assumed)]));
  const years = [...new Set(results['1x'].log.map(d => d.day.slice(0, 4)))];
  const rows = [...years, 'TOTAL'].map(year => {
    const pick = name => results[name].trades.filter(t => year === 'TOTAL' || t.date.startsWith(year));
    const base = pick('1x');
    const at = Object.fromEntries(LEVELS.map(([name]) => [name, summarize(pick(name).map(t => t.netR))]));
    return {
      year, trades: base.length, at,
      avgStop: mean(base.map(t => t.stopDistance)), avgCostR: mean(base.map(t => t.costR)),
      exits: Object.fromEntries(['target', 'stop', 'end_of_day'].map(r => [r, base.filter(t => t.exitReason === r).length])),
      days: results['1x'].log.filter(d => year === 'TOTAL' || d.day.startsWith(year)),
    };
  });
  return { results, rows };
}

function print(rows, assumed) {
  console.log(`Costs are ASSUMED, not measured from a broker: spread ${assumed.spread}, slippage ${assumed.slippage} per market fill.`);
  console.log('When one candle reaches both stop and target, the stop is assumed first. News is not filtered.\n');
  console.log('year  | trades | net R 0x | net R 1x | net R 1.5x | win % 1x | exp R 0x | exp R 1x | exp R 1.5x | PF 1x | maxDD R | avg stop | avg cost R | target/stop/eod');
  for (const r of rows) {
    const one = r.at['1x'];
    const cell = (s, key, d) => (s.trades ? signed(s[key], d) : 'n/a');
    console.log([
      r.year.padEnd(5), String(r.trades).padStart(6),
      cell(r.at['0x'], 'netR').padStart(8), cell(one, 'netR').padStart(8), cell(r.at['1.5x'], 'netR').padStart(10),
      (one.trades ? num(one.winRate * 100, 1) : 'n/a').padStart(8),
      cell(r.at['0x'], 'expectancyR', 3).padStart(8), cell(one, 'expectancyR', 3).padStart(8), cell(r.at['1.5x'], 'expectancyR', 3).padStart(10),
      (one.trades ? num(one.profitFactor) : 'n/a').padStart(5), (one.trades ? num(one.maxDrawdownR) : 'n/a').padStart(7),
      num(r.avgStop).padStart(8), num(r.avgCostR, 3).padStart(10),
      `${r.exits.target}/${r.exits.stop}/${r.exits.end_of_day}`.padStart(15),
    ].join(' | '));
  }
  const total = rows.at(-1);
  const count = o => total.days.filter(d => d.outcome === o).length;
  const skipped = n => total.days.reduce((a, d) => a + d.notes.filter(x => x === n).length, 0);
  console.log(`\nDays: ${total.days.length} | traded ${count('trade')} | previous range too small ${count('skip_small_range')} | both sides swept (ambiguous) ${count('ambiguous')} | no setup ${count('no_setup')} | warm-up ${count('warm_up')}`);
  console.log(`Confirmations skipped: reward-to-risk below ${RULES.minRR}: ${skipped('skip_rr')} | invalid stop: ${skipped('skip_stop_invalid')}`);
  const t = total.at['1x'];
  if (t.trades) console.log(`95% interval of expectancy at 1x (blocks of trades): ${signed(t.blockCi.low, 3)}R to ${signed(t.blockCi.high, 3)}R`);
}

function writeTrades(file, trades) {
  const iso = t => new Date(t * 1000).toISOString();
  const cols = ['date', 'direction', 'pdh', 'pdl', 'sweep_extreme', 'entry_time', 'entry_price', 'stop', 'target', 'exit_time', 'exit_price', 'exit_reason', 'gross_r', 'cost_r', 'net_r'];
  const rows = trades.map(t => [t.date, t.direction, t.pdh, t.pdl, t.sweepExtreme, iso(t.entryTime), t.entryPrice.toFixed(2), t.stop, t.target, iso(t.exitTime), t.exitPrice.toFixed(2), t.exitReason, t.grossR.toFixed(4), t.costR.toFixed(4), t.netR.toFixed(4)].join(','));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [cols.join(','), ...rows].join('\n') + '\n');
}

function main(argv) {
  const files = [], base = costsFor(resolve(), 'XAU/USD');
  const assumed = { spread: base.spread, slippage: base.slippage, commission: base.commission || 0 };
  let out = 'crt-tbs/results/trades.csv';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--trades') out = argv[++i];
    else if (argv[i] === '--spread') assumed.spread = Number(argv[++i]);
    else if (argv[i] === '--slippage') assumed.slippage = Number(argv[++i]);
    else files.push(argv[i]);
  }
  if (!files.length || !Number.isFinite(assumed.spread) || !Number.isFinite(assumed.slippage)) { console.error('Usage: node crt-tbs/backtest.js FILE.csv [MORE.csv ...] [--trades out.csv] [--spread N] [--slippage N]'); process.exit(2); }
  for (const f of files) if (!fs.existsSync(f)) { console.error(`${f} does not exist.`); process.exit(2); }

  const byTime = new Map();
  for (const f of files) {
    const loaded = loadCsv(f);
    for (const c of loaded.candles) byTime.set(c.t, c);
    console.log(`${f}: ${loaded.candles.length} candles | data ${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 12)}`);
  }
  const raw = [...byTime.values()].sort((a, b) => a.t - b.t);
  const gaps = raw.slice(1, 500).map((c, i) => c.t - raw[i].t).sort((a, b) => a - b);
  if (![300, 900].includes(gaps[gaps.length >> 1])) { console.error('The files must hold 5m or 15m candles.'); process.exit(2); }
  const candles = to15m(raw);
  const { results, rows } = backtest(candles, assumed);
  const seen = rows.slice(0, -1).filter(r => SEEN.includes(r.year)).map(r => r.year);
  console.log(`\nCRT + TBS v1, Gold XAU/USD, 15m. Day = UTC calendar day, Monday to Friday.`);
  if (seen.length) console.log(`EXPLORATORY: ${seen.join(', ')} were already seen during SMC research. These results are not proof of an edge.`);
  print(rows, assumed);
  writeTrades(out, results['1x'].trades);
  console.log(`\nTrade log (1x assumed costs): ${out}`);
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { backtest, writeTrades };
