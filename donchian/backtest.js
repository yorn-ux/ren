#!/usr/bin/env node
// Exploratory backtest of Donchian Breakout 1H.
//   node donchian/backtest.js FILE.csv [MORE.csv ...]      (5m or 1h candles; columns time,open,high,low,close; UTC)
const fs = require('fs');
const path = require('path');
const { loadCsv } = require('../backtest/lib');
const { resolve, costsFor } = require('../strategyConfig');
const { RULES, to1h, run } = require('./strategy');

const base = costsFor(resolve(), 'XAU/USD');
const ONE = { spread: base.spread, slippage: base.slippage, commission: base.commission || 0 };
const at = x => ({ spread: ONE.spread * x, slippage: ONE.slippage * x, commission: ONE.commission * x });
const LEVELS = [['0x', 0], ['1x', 1], ['1.5x', 1.5]];
const WEEK = 7 * 86400, SUNDAY = 3 * 86400;              // 1970-01-04 was a Sunday
const year = t => new Date(t * 1000).getUTCFullYear();
const iso = t => new Date(t * 1000).toISOString().slice(0, 16) + 'Z';
const sum = a => a.reduce((x, y) => x + y, 0);
const mean = a => (a.length ? sum(a) / a.length : 0);
const f = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : 'n/a');

function stats(list) {
  const closed = list.filter(t => t.exitReason !== 'open_at_end');
  const r = closed.map(t => t.netR);
  const win = sum(r.filter(x => x > 0)), loss = -sum(r.filter(x => x < 0));
  let equity = 0, peak = 0, dd = 0;
  for (const t of [...closed].sort((a, b) => a.exitTime - b.exitTime)) { equity += t.netR; peak = Math.max(peak, equity); dd = Math.max(dd, peak - equity); }
  return { n: closed.length, winRate: closed.length ? r.filter(x => x > 0).length / closed.length * 100 : NaN, net: sum(r), exp: closed.length ? mean(r) : NaN, pf: loss ? win / loss : NaN, dd };
}

function main(args) {
  if (!args.length) { console.error('Usage: node donchian/backtest.js FILE.csv [MORE.csv ...]'); process.exit(2); }
  const byTime = new Map(), warnings = [];
  for (const file of args) {
    const loaded = loadCsv(file);
    warnings.push(...loaded.warnings.map(w => `${path.basename(file)}: ${w}`));
    for (const c of loaded.candles) byTime.set(c.t, c);
  }
  const raw = [...byTime.values()].sort((a, b) => a.t - b.t);
  if (!raw.length) { console.error('No candles in those files.'); process.exit(1); }
  if (year(raw[0].t) < 2022) { console.error('These files start before 2022. Unseen years are not to be run yet (donchian/README.md).'); process.exit(1); }
  const candles = to1h(raw);
  const runs = new Map(LEVELS.map(([k, x]) => [k, run(candles, at(x))]));
  const years = [...new Set(candles.map(c => year(c.t)))];
  const weeksIn = y => new Set(candles.filter(c => y === 'TOTAL' || year(c.t) === y).map(c => Math.floor((c.t - SUNDAY) / WEEK))).size;
  const pick = (k, y) => runs.get(k).trades.filter(t => y === 'TOTAL' || year(t.entryTime) === y);

  const out = [];
  const say = (s = '') => { console.log(s); out.push(s); };
  const table = (title, head, row) => {
    say(`\n${title}`); say(head);
    for (const y of [...years, 'TOTAL']) say(row(y));
  };
  const col = (v, w = 8) => String(v).padStart(w);

  say('DONCHIAN BREAKOUT 1H - EXPLORATORY. Gold 2022-2026 has been seen before: this is not proof of an edge.');
  say(`Data: ${candles.length} 1H candles, ${iso(candles[0].t)} to ${iso(candles.at(-1).t)}. Candles assumed to be bid (unverified).`);
  say(`Costs ASSUMED, not measured: spread ${ONE.spread}, slippage ${ONE.slippage}. Each cost level is a full independent run.`);
  for (const w of warnings) say(`Data note: ${w}`);

  table('TRADES AND FREQUENCY (closed trades, by year of entry)', 'year   weeks  trades 0x  trades 1x  trades 1.5x  per week (1x)', y => {
    const n = LEVELS.map(([k]) => stats(pick(k, y)).n);
    return `${String(y).padEnd(5)} ${col(weeksIn(y), 6)} ${col(n[0], 10)} ${col(n[1], 10)} ${col(n[2], 12)} ${col(f(n[1] / weeksIn(y)), 14)}`;
  });
  for (const [k] of LEVELS) {
    table(`RESULTS AT ${k} COSTS`, 'year   trades   win %    net R    exp R       PF  max DD R', y => {
      const s = stats(pick(k, y));
      return `${String(y).padEnd(5)} ${col(s.n, 6)} ${col(f(s.winRate, 1), 7)} ${col(f(s.net))} ${col(f(s.exp, 3))} ${col(f(s.pf))} ${col(f(s.dd), 9)}`;
    });
  }
  table('HOLDING, STOP AND COST (1x)', 'year   avg hours  avg stop  stop/spread  avg cost R', y => {
    const l = pick('1x', y).filter(t => t.exitReason !== 'open_at_end'), stop = mean(l.map(t => t.risk));
    return `${String(y).padEnd(5)} ${col(f(mean(l.map(t => t.holdingHours)), 1), 9)} ${col(f(stop), 9)} ${col(f(stop / ONE.spread, 1), 12)} ${col(f(mean(l.map(t => t.costR)), 3), 11)}`;
  });
  table('EXIT REASONS (1x)', 'year     stop  channel  open at end', y => {
    const n = r => pick('1x', y).filter(t => t.exitReason === r).length;
    return `${String(y).padEnd(5)} ${col(n('stop'), 7)} ${col(n('channel_exit'))} ${col(n('open_at_end'), 12)}`;
  });
  for (const side of ['LONG', 'SHORT']) {
    table(`${side} TRADES (1x)`, 'year   trades   win %    net R    exp R       PF', y => {
      const s = stats(pick('1x', y).filter(t => t.direction === side));
      return `${String(y).padEnd(5)} ${col(s.n, 6)} ${col(f(s.winRate, 1), 7)} ${col(f(s.net))} ${col(f(s.exp, 3))} ${col(f(s.pf))}`;
    });
  }

  const open = pick('1x', 'TOTAL').filter(t => t.exitReason === 'open_at_end');
  for (const t of open) say(`\nStill open at the end of the data: ${t.direction} from ${iso(t.entryTime)}, marked at ${f(t.netR)}R. Not in the statistics.`);
  const skipped = runs.get('1x').log;
  say(`\nSkipped signals (1x): ${skipped.length}`);
  for (const s of skipped.slice(0, 15)) say(`  ${iso(s.time)} ${s.direction} ${s.reason}`);
  if (skipped.length > 15) say(`  ... and ${skipped.length - 15} more`);

  const one = stats(pick('1x', 'TOTAL')), high = stats(pick('1.5x', 'TOTAL')), perWeek = one.n / weeksIn('TOTAL');
  say('\nPRE-REGISTERED MARKS (meant for a future unseen test; shown here for information only)');
  const mark = (ok, text) => say(`  ${ok ? 'met    ' : 'NOT met'}  ${text}`);
  mark(one.n >= 100, `at least 100 trades: ${one.n}`);
  mark(one.exp > 0, `expectancy above 0: ${f(one.exp, 3)}R`);
  mark(one.pf >= 1.2, `profit factor at least 1.2: ${f(one.pf)}`);
  mark(high.exp > 0, `expectancy above 0 at 1.5x costs: ${f(high.exp, 3)}R`);
  say(`  frequency: ${f(perWeek)} trades a week (${perWeek < 3 ? 'BELOW' : 'at or above'} 3 a week)`);

  const dir = 'donchian/results';
  fs.mkdirSync(dir, { recursive: true });
  const head = 'signal_time,direction,donchian_upper,donchian_lower,atr,entry_time,entry_price,stop,exit_time,exit_price,exit_reason,holding_hours,gross_r,cost_r,net_r';
  const rows = runs.get('1x').trades.map(t => [iso(t.signalTime), t.direction, f(t.upper), f(t.lower), f(t.atr, 4), iso(t.entryTime), f(t.entryPrice), f(t.stop), iso(t.exitTime), f(t.exitPrice), t.exitReason, f(t.holdingHours, 0), f(t.grossR, 4), f(t.costR, 4), f(t.netR, 4)].join(','));
  fs.writeFileSync(`${dir}/trades.csv`, [head, ...rows].join('\n') + '\n');
  fs.writeFileSync(`${dir}/report.txt`, out.join('\n') + '\n');
  console.log(`\nSaved ${dir}/report.txt and ${dir}/trades.csv (1x costs). Rules: entry ${RULES.entryPeriod}, exit ${RULES.exitPeriod}, ATR ${RULES.atrPeriod} x ${RULES.atrMultiple}.`);
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { stats };
