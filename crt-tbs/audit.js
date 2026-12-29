#!/usr/bin/env node
// Audit of a CRT + TBS run. Changes nothing: it reruns the frozen rules and checks them.
//   node crt-tbs/audit.js FILE.csv [MORE.csv ...]      (the same files as the backtest)
const fs = require('fs');
const { loadCsv } = require('../backtest/lib');
const { resolve, costsFor } = require('../strategyConfig');
const { to15m, run, dayKey } = require('./strategy');

const base = costsFor(resolve(), 'XAU/USD');
const ONE = { spread: base.spread, slippage: base.slippage, commission: base.commission || 0 };
const at = x => ({ spread: ONE.spread * x, slippage: ONE.slippage * x, commission: ONE.commission * x });
const out = [];
const say = (s = '') => { console.log(s); out.push(s); };
const f = (n, d = 2) => (n > 0 ? '+' : '') + n.toFixed(d);
const sum = a => a.reduce((x, y) => x + y, 0);
const iso = t => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');

// Read the raw rows with a separate parser, so the checks do not rely on the loader they are checking.
function rawRows(files) {
  const rows = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines.slice(1)) {
      const [time, open, high, low, close] = line.split(',');
      rows.push({ t: Date.parse(time) / 1000, open: +open, high: +high, low: +low, close: +close, file });
    }
  }
  return rows.sort((a, b) => a.t - b.t);
}

// Weekend closure, written again here: Friday 17:00 to Sunday 17:00 New York time. Some providers fill it with rows.
const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
function marketClosed(t) {
  const p = Object.fromEntries(NY.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
  return p.weekday === 'Sat' || (p.weekday === 'Sun' && +p.hour < 17) || (p.weekday === 'Fri' && +p.hour >= 17);
}

function verify(trade, byDay, days) {
  const fails = [], flags = [];
  const i = days.indexOf(trade.date), prevDay = days[i - 1];
  const prev = byDay.get(prevDay) || [], today = byDay.get(trade.date) || [];
  const near = (a, b) => Math.abs(a - b) < 0.006;
  if (!near(Math.max(...prev.map(c => c.high)), trade.pdh) || !near(Math.min(...prev.map(c => c.low)), trade.pdl)) fails.push('PDH/PDL');
  const confirm = today.filter(c => c.t >= trade.entryTime - 900 && c.t < trade.entryTime);
  const short = trade.direction === 'SELL';
  if (!confirm.length || !near(confirm.at(-1).close, trade.close) || !(short ? trade.close < trade.pdh : trade.close > trade.pdl)) fails.push('confirmation close');
  // The sweep wick, rebuilt from raw rows. A sweep starts on a candle that goes beyond the level after a close inside it.
  // So the candle before the confirmation belongs to the sweep only if it started one and did not close back inside.
  const bar = from => {
    const rows = today.filter(c => c.t >= from && c.t < from + 900);
    return rows.length ? { high: Math.max(...rows.map(c => c.high)), low: Math.min(...rows.map(c => c.low)), close: rows.at(-1).close } : null;
  };
  const level = short ? trade.pdh : trade.pdl;
  const beyond = c => short ? c.high > level : c.low < level;
  const inside = close => short ? close <= level : close >= level;
  const last = bar(trade.entryTime - 900), before = bar(trade.entryTime - 1800);
  const earlier = today.filter(c => c.t < trade.entryTime - 1800).at(-1) || prev.at(-1);
  const twoBars = !!before && !!earlier && beyond(before) && inside(earlier.close) && !(short ? before.close < level : before.close > level);
  const used = twoBars ? [before, last] : [last];
  const wick = !last ? NaN : short ? Math.max(...used.map(c => c.high)) : Math.min(...used.map(c => c.low));
  if (!near(wick, trade.sweepExtreme) || !(short ? wick > trade.pdh : wick < trade.pdl)) fails.push('sweep wick');
  if (!twoBars && before && (short ? before.high >= trade.stop : before.low <= trade.stop))
    flags.push('the candle before the sweep wicked past the stop (not part of the sweep: the close before it was outside the level)');
  const exitBar = today.filter(c => c.t >= trade.exitTime - 900 && c.t < trade.exitTime);
  const hi = Math.max(...exitBar.map(c => c.high)), lo = Math.min(...exitBar.map(c => c.low));
  if (trade.exitReason === 'target' && !(short ? lo + ONE.spread <= trade.target : hi >= trade.target)) fails.push('target not reached in raw data');
  if (trade.exitReason === 'end_of_day' && !near(today.filter(c => c.t < trade.exitTime).at(-1).close, short ? trade.exitPrice - ONE.spread - ONE.slippage : trade.exitPrice + ONE.slippage)) fails.push('end-of-day close');

  const window = [...prev, ...today.filter(c => c.t < trade.exitTime)];
  const seen = new Set(), dup = window.filter(c => seen.has(c.t) || !seen.add(c.t)).length;
  if (dup) fails.push(`${dup} duplicated candles`);
  if (window.some(c => !(c.low > 0 && c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close)))) fails.push('impossible price');
  const step = prev.length > 1 ? Math.min(...prev.slice(1).map((c, k) => c.t - prev[k].t).filter(d => d > 0)) : 300;
  let gaps = 0, longest = 0;
  for (const list of [prev, today.filter(c => c.t < trade.exitTime)]) {
    for (let k = 1; k < list.length; k++) { const d = list[k].t - list[k - 1].t; if (d > step) { gaps++; longest = Math.max(longest, d / 60); } }
  }
  if (gaps) flags.push(`${gaps} time gaps (longest ${longest} min)`);
  const ranges = window.map(c => c.high - c.low).sort((a, b) => a - b), median = ranges[ranges.length >> 1];
  const spikes = window.filter(c => c.high - c.low > 20 * median);
  if (spikes.length) flags.push(`${spikes.length} candles over 20x the median range`);
  if (trade.stopDistance < 5 * ONE.spread) flags.push(`tiny stop ${trade.stopDistance.toFixed(2)} (${(trade.stopDistance / ONE.spread).toFixed(1)}x spread)`);
  if (new Date(`${trade.date}T00:00:00Z`).getUTCDay() === 1) {
    // Sunday evening is left out by design. Did price already trade beyond the level there?
    const sunday = byDay.get(dayKey(Date.parse(`${trade.date}T00:00:00Z`) / 1000 - 86400)) || [];
    const beyond = sunday.some(c => (short ? c.high > trade.pdh : c.low < trade.pdl));
    flags.push(`Monday: PDH/PDL from ${prevDay}${beyond ? ', level ALREADY traded through on Sunday evening' : ''}`);
  }
  return { fails, flags };
}

function row(t, v) {
  say(`${t.date} ${t.direction.padEnd(4)} | PDH ${t.pdh.toFixed(2)} PDL ${t.pdl.toFixed(2)} | sweep ${t.sweepExtreme.toFixed(2)} | entry ${iso(t.entryTime)} @ ${t.entryPrice.toFixed(2)} | stop ${t.stop.toFixed(2)} | target ${t.target.toFixed(2)}`);
  say(`     exit ${iso(t.exitTime)} @ ${t.exitPrice.toFixed(2)} ${t.exitReason} | gross ${f(t.grossR)}R cost ${t.costR.toFixed(2)}R net ${f(t.netR)}R | ${v.fails.length ? `FAILED: ${v.fails.join(', ')}` : 'checks passed'}${v.flags.length ? ` | ${v.flags.join('; ')}` : ''}`);
}

function main(files) {
  if (!files.length) { console.error('Usage: node crt-tbs/audit.js FILE.csv [MORE.csv ...]'); process.exit(2); }
  const byTime = new Map();
  for (const file of files) for (const c of loadCsv(file).candles) byTime.set(c.t, c);
  const candles = to15m([...byTime.values()].sort((a, b) => a.t - b.t));
  const runs = { '0x': run(candles, at(0), ONE).trades, '1x': run(candles, at(1), ONE).trades, '1.5x': run(candles, at(1.5), ONE).trades };
  const years = [...new Set(runs['1x'].map(t => t.date.slice(0, 4)))];
  const of = (list, y) => (y === 'TOTAL' ? list : list.filter(t => t.date.startsWith(y)));

  say('CRT + TBS AUDIT (rules unchanged)');
  say(`Assumed 1x costs: spread ${ONE.spread}, slippage ${ONE.slippage}.`);
  say('\n1. FORMULAS  (C = confirmation close, s = spread, p = slippage, all at the cost level being run)');
  say('Long : entry C+s+p. Stop exit min(stop,open)-p. Target exit target. End of day close-p. R unit = entry-stop.');
  say('Short: entry C-p. Stop exit max(stop,open+s)+p, triggered when high+s >= stop. Target exit target, reached when low+s <= target.');
  say('       End of day close+s+p. R unit = stop-entry.');
  say('net R = (price move between the fills - commission) / R unit. The R unit DOES change with costs.');

  say('\nTRADE COUNTS (selection uses 1x costs at every level)');
  say('year  |   0x |   1x | 1.5x');
  for (const y of [...years, 'TOTAL']) say(`${y.padEnd(5)} | ${String(of(runs['0x'], y).length).padStart(4)} | ${String(of(runs['1x'], y).length).padStart(4)} | ${String(of(runs['1.5x'], y).length).padStart(4)}`);
  const key = t => `${t.date} ${t.direction} ${t.entryTime}`;
  const same = ['0x', '1.5x'].every(k => runs[k].length === runs['1x'].length && runs[k].every((t, i) => key(t) === key(runs['1x'][i])));
  say(`Identical trades (date, direction, entry time) at all three levels: ${same ? 'YES' : 'NO'}`);

  say('\nRECONCILIATION: difference = money taken + change of R unit + trades whose exit changed');
  const reconcile = (from, to) => {
    say(`\n${from} -> ${to}`);
    say('year  | difference | money taken | R unit | exit changed | trades changed');
    const changed = [];
    for (const y of [...years, 'TOTAL']) {
      const a = of(runs[from], y), b = of(runs[to], y);
      let money = 0, unit = 0, path = 0, n = 0;
      a.forEach((x, i) => {
        const z = b[i];
        if (x.exitReason !== z.exitReason || x.exitTime !== z.exitTime) { path += x.netR - z.netR; n++; if (y === 'TOTAL') changed.push([x, z]); return; }
        const moveX = x.netR * x.stopDistance, moveZ = z.netR * z.stopDistance;
        money += (moveX - moveZ) / z.stopDistance;
        unit += moveX / x.stopDistance - moveX / z.stopDistance;
      });
      say(`${y.padEnd(5)} | ${(sum(a.map(t => t.netR)) - sum(b.map(t => t.netR))).toFixed(2).padStart(10)} | ${money.toFixed(2).padStart(11)} | ${unit.toFixed(2).padStart(6)} | ${path.toFixed(2).padStart(12)} | ${String(n).padStart(3)}`);
    }
    say('Largest exit changes:');
    for (const [x, z] of changed.sort((p, q) => (q[0].netR - q[1].netR) - (p[0].netR - p[1].netR)).slice(0, 8)) {
      say(`  ${x.date} ${x.direction} | stop distance ${x.stopDistance.toFixed(2)} -> ${z.stopDistance.toFixed(2)} | ${x.exitReason} ${f(x.netR)}R -> ${z.exitReason} ${f(z.netR)}R`);
    }
  };
  reconcile('0x', '1x');
  reconcile('1x', '1.5x');

  const one = runs['1x'];
  const oldCost = t => (ONE.spread + ONE.slippage * (t.exitReason === 'target' ? 1 : 2) + ONE.commission) / t.stopDistance;
  say('\nTHE BUG: cost_r charged the spread to every trade. Net R was not affected.');
  say('year  | net R 1x before | after | avg cost R before | avg cost R after | short trades affected');
  for (const y of [...years, 'TOTAL']) {
    const l = of(one, y), net = f(sum(l.map(t => t.netR)));
    say(`${y.padEnd(5)} | ${net.padStart(15)} | ${net.padStart(5)} | ${(sum(l.map(oldCost)) / l.length).toFixed(3).padStart(17)} | ${(sum(l.map(t => t.costR)) / l.length).toFixed(3).padStart(16)} | ${l.filter(t => Math.abs(oldCost(t) - t.costR) > 1e-9).length}`);
  }

  say('\nWORKED EXAMPLES (1x)');
  for (const [label, t] of [['long', one.find(t => t.direction === 'BUY' && t.exitReason === 'stop')], ['short', one.find(t => t.direction === 'SELL' && t.exitReason === 'stop')]]) {
    if (!t) continue;
    const buy = t.direction === 'BUY', move = buy ? t.exitPrice - t.entryPrice : t.entryPrice - t.exitPrice;
    say(`${label} ${t.date}: C ${t.close.toFixed(2)}, stop ${t.stop.toFixed(2)}, entry ${t.entryPrice.toFixed(2)}, exit ${t.exitPrice.toFixed(2)}`);
    say(`  R unit ${t.stopDistance.toFixed(2)} | move ${f(move)} | net ${f(move)} / ${t.stopDistance.toFixed(2)} = ${f(t.netR, 3)}R | gross ${f(t.grossR, 3)}R | cost ${t.costR.toFixed(3)}R`);
  }

  const all = rawRows(files), byDay = new Map(), filler = new Map();
  for (const c of all) {
    const d = dayKey(c.t), map = marketClosed(c.t) ? filler : byDay;
    if (!map.has(d)) map.set(d, []);
    map.get(d).push(c);
  }
  const days = [...byDay.keys()].sort().filter(d => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
  const checked = new Map(one.map(t => [t, verify(t, byDay, days)]));
  const best = [...one].sort((a, b) => b.netR - a.netR);

  say('\n2. FIFTEEN LARGEST WINNERS (1x), checked against the raw CSV rows');
  for (const t of best.filter(t => t.netR > 0).slice(0, 15)) row(t, checked.get(t));
  const winners = best.filter(t => t.netR > 0), profit = sum(winners.map(t => t.netR)), total = sum(one.map(t => t.netR));
  say(`\nWinning trades ${winners.length}, gross profit ${profit.toFixed(2)}R, losses ${(total - profit).toFixed(2)}R, total ${f(total)}R`);
  say(`Top 5 winners: ${(sum(winners.slice(0, 5).map(t => t.netR)) / profit * 100).toFixed(1)}% of gross profit. Top 10: ${(sum(winners.slice(0, 10).map(t => t.netR)) / profit * 100).toFixed(1)}%.`);
  say('Sensitivity only, largest winner at each cost level removed:');
  for (const k of ['0x', '1x', '1.5x']) { const l = runs[k], top = Math.max(...l.map(t => t.netR)); say(`  ${k.padEnd(4)} total ${f(sum(l.map(t => t.netR)))}R -> ${f(sum(l.map(t => t.netR)) - top)}R (removed ${f(top)}R)`); }

  say('\n3. 2023: TEN LARGEST WINNERS (1x)');
  const y23 = best.filter(t => t.date.startsWith('2023') && t.netR > 0);
  for (const t of y23.slice(0, 10)) row(t, checked.get(t));
  say('\nBY YEAR (1x): winners, gross profit, largest winner, median stop distance');
  for (const y of years) {
    const l = of(one, y), w = l.filter(t => t.netR > 0), stops = l.map(t => t.stopDistance).sort((a, b) => a - b);
    say(`  ${y}: ${w.length} winners, ${sum(w.map(t => t.netR)).toFixed(2)}R, largest ${w.length ? Math.max(...w.map(t => t.netR)).toFixed(2) : 0}R, median stop ${stops[stops.length >> 1].toFixed(2)}`);
  }

  // Gold pauses for an hour every weekday at 17:00 New York, which is 21:00 UTC in summer and 22:00 in winter.
  // A file in another timezone would show the pause at other hours.
  const pauses = {};
  for (const list of byDay.values()) {
    for (let k = 1; k < list.length; k++) {
      const gap = list[k].t - list[k - 1].t;
      if (gap < 55 * 60 || gap > 2 * 3600) continue;
      const h = new Date((list[k - 1].t + 300) * 1000).getUTCHours(); pauses[h] = (pauses[h] || 0) + 1;
    }
  }
  say('\nTIMEZONE CHECK: UTC hour at which the daily one-hour pause starts (expected 21 and 22)');
  say(`  ${Object.entries(pauses).sort((a, b) => b[1] - a[1]).map(([h, n]) => `${h}:00 x${n}`).join(', ') || 'no pause found'}`);

  say(`\nWEEKEND FILLER ROWS (market closed, not used by the strategy): ${[...filler.values()].reduce((n, l) => n + l.length, 0)}`);
  say('Trade days where counting them would have changed PDH or PDL:');
  let changed = 0;
  for (const t of one) {
    const prevDay = days[days.indexOf(t.date) - 1], extra = filler.get(prevDay) || [];
    const high = Math.max(t.pdh, ...extra.map(c => c.high)), low = Math.min(t.pdl, ...extra.map(c => c.low));
    if (high - t.pdh < 0.006 && t.pdl - low < 0.006) continue;
    changed++;
    const odd = extra.filter(c => c.high > t.pdh || c.low < t.pdl);
    say(`  ${t.date} (previous day ${prevDay}): PDH ${t.pdh.toFixed(2)} -> ${high.toFixed(2)}, PDL ${t.pdl.toFixed(2)} -> ${low.toFixed(2)}; ${odd.length} filler rows outside the range, ${iso(odd[0].t)} to ${iso(odd.at(-1).t)}`);
  }
  if (!changed) say('  none');

  const bad = [...checked].filter(([, v]) => v.fails.length);
  say(`\nRAW DATA CHECKS ON ALL ${one.length} TRADES: ${bad.length} with a failed check.`);
  for (const [t, v] of bad.slice(0, 20)) say(`  ${t.date} ${t.direction} ${t.exitReason} ${f(t.netR)}R: ${v.fails.join(', ')}`);
  const tiny = one.filter(t => t.stopDistance < 5 * ONE.spread);
  say(`Tiny stops (under 5x spread): ${tiny.length} trades, net ${f(sum(tiny.map(t => t.netR)))}R, of which winners ${f(sum(tiny.filter(t => t.netR > 0).map(t => t.netR)))}R`);
  fs.mkdirSync('crt-tbs/results', { recursive: true });
  fs.writeFileSync('crt-tbs/results/audit-report.txt', out.join('\n') + '\n');
  console.log('\nSaved to crt-tbs/results/audit-report.txt');
}

main(process.argv.slice(2));
