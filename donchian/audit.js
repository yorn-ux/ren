#!/usr/bin/env node
// Audit of the Donchian 1H exploratory result. It reruns the frozen rules and measures them; it changes nothing.
//   node donchian/audit.js FILE.csv [MORE.csv ...]      (the same files as the backtest)
const fs = require('fs');
const path = require('path');
const { loadCsv } = require('../backtest/lib');
const { resolve, costsFor } = require('../strategyConfig');
const { RULES, to1h, marketHour, run } = require('./strategy');

const base = costsFor(resolve(), 'XAU/USD');
const ONE = { spread: base.spread, slippage: base.slippage, commission: base.commission || 0 };
const at = x => ({ spread: ONE.spread * x, slippage: ONE.slippage * x, commission: ONE.commission * x });
const H = 3600, DAY = 86400, SEED = 20261230, RESAMPLES = 10000, BLOCK = 20, PLACEBO = 2000;
const out = [];
const say = (s = '') => { console.log(s); out.push(s); };
const sum = a => a.reduce((x, y) => x + y, 0);
const mean = a => (a.length ? sum(a) / a.length : 0);
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return !s.length ? NaN : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const f = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : 'n/a');
const sg = (n, d = 2) => (n > 0 ? '+' : '') + f(n, d);
const iso = t => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
const year = t => new Date(t * 1000).getUTCFullYear();
const pct = (a, b) => (b ? (a / b * 100).toFixed(1) + '%' : 'n/a');
const col = (v, w = 8) => String(v).padStart(w);
const rng = seed => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

function stats(list) {
  const r = list.map(t => t.netR), win = sum(r.filter(x => x > 0)), loss = -sum(r.filter(x => x < 0));
  return { n: r.length, net: sum(r), exp: mean(r), pf: loss ? win / loss : NaN, winRate: r.length ? r.filter(x => x > 0).length / r.length * 100 : NaN, gross: win };
}

// Raw rows read by a separate parser, so the checks do not rely on the loader and builder being checked.
function rawRows(files) {
  const map = new Map(), NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
  let rows = 0, duplicates = 0, weekend = 0;
  for (const file of files) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(1)) {
      const [time, open, high, low, close] = line.split(',');
      const t = Date.parse(time) / 1000; rows++;
      const p = Object.fromEntries(NY.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
      if (p.weekday === 'Sat' || (p.weekday === 'Sun' && +p.hour < 17) || (p.weekday === 'Fri' && +p.hour >= 17)) { weekend++; continue; }
      if (map.has(t)) duplicates++;
      map.set(t, { t, open: +open, high: +high, low: +low, close: +close });
    }
  }
  return { list: [...map.values()].sort((a, b) => a.t - b.t), rows, duplicates, weekend };
}

function main(files) {
  if (!files.length) { console.error('Usage: node donchian/audit.js FILE.csv [MORE.csv ...]'); process.exit(2); }
  const byTime = new Map(); let gaps = [];
  for (const file of files) {
    const l = loadCsv(file);
    gaps.push(...l.gaps.map(g => ({ ...g, file: path.basename(file) })));
    for (const c of l.candles) byTime.set(c.t, c);
  }
  gaps = gaps.sort((a, b) => a.from - b.from);
  const five = [...byTime.values()].sort((a, b) => a.t - b.t);
  if (year(five[0].t) < 2022) { console.error('These files start before 2022. Unseen years are not to be run yet.'); process.exit(1); }
  const candles = to1h(five), idx = new Map(candles.map((c, i) => [c.t, i]));
  const raw = rawRows(files), rawHour = new Map();
  for (const c of raw.list) { const h = Math.floor(c.t / H) * H; if (!rawHour.has(h)) rawHour.set(h, []); rawHour.get(h).push(c); }
  const rawHours = [...rawHour.keys()].sort((a, b) => a - b), rawIdx = new Map(rawHours.map((h, i) => [h, i]));

  const results = {}; for (const [k, x] of [['0x', 0], ['1x', 1], ['1.5x', 1.5]]) results[k] = run(candles, at(x));
  const closed = k => results[k].trades.filter(t => t.exitReason !== 'open_at_end');
  const one = closed('1x'), byExit = [...one].sort((a, b) => a.exitTime - b.exitTime), best = [...one].sort((a, b) => b.netR - a.netR);
  const years = [...new Set(candles.map(c => year(c.t)))];
  // Where each exit happened: at a candle's open (channel or gap) or inside a candle (stop).
  const exitInfo = t => {
    const c = candles[idx.get(t.exitTime)];
    const long = t.direction === 'LONG';
    if (c && t.exitReason === 'channel_exit') return { candle: c, type: 'channel' };
    if (c && (long ? c.open <= t.stop : c.open + ONE.spread >= t.stop) && Math.abs(t.exitPrice - (long ? c.open - ONE.slippage : c.open + ONE.spread + ONE.slippage)) < 1e-6) return { candle: c, type: 'gap' };
    return { candle: candles[idx.get(t.exitTime - H)], type: 'intrabar' };
  };

  say('DONCHIAN 1H AUDIT - rules, parameters and costs unchanged. 2022-2026 is EXPLORATORY.');
  say(`1x costs ASSUMED: spread ${ONE.spread}, slippage ${ONE.slippage}. Closed trades at 1x: ${one.length}, net ${sg(sum(one.map(t => t.netR)))}R.`);

  // ---- 1. concentration ------------------------------------------------------------------------------------
  const all = stats(one);
  say('\n1. PROFIT CONCENTRATION (1x)');
  say(`Gross profit ${f(all.gross)}R from ${one.filter(t => t.netR > 0).length} winners.`);
  for (const n of [5, 10, 20]) say(`  top ${String(n).padEnd(2)} winners: ${f(sum(best.slice(0, n).map(t => t.netR)))}R = ${pct(sum(best.slice(0, n).map(t => t.netR)), all.gross)} of gross profit`);
  for (const [label, n] of [['all trades', 0], ['without largest winner', 1], ['without top 5', 5], ['without top 10', 10], ['without top 20', 20]]) {
    const s = stats(best.slice(n)); say(`  ${label.padEnd(24)} net ${col(sg(s.net))}R  PF ${f(s.pf)}`);
  }

  // Independent rebuild of one trade from the raw 5m rows.
  const agg = h => { const r = rawHour.get(h); return r && { t: h, open: r[0].open, high: Math.max(...r.map(c => c.high)), low: Math.min(...r.map(c => c.low)), close: r.at(-1).close }; };
  const rawAtr = []; { let s = 0, a = null; for (let i = 1; i < rawHours.length; i++) { const c = agg(rawHours[i]), pc = agg(rawHours[i - 1]).close; const tr = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc)); if (i <= RULES.atrPeriod) { s += tr; if (i === RULES.atrPeriod) a = s / i; } else a = (a * (RULES.atrPeriod - 1) + tr) / RULES.atrPeriod; rawAtr[i] = a; } }
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const extremes = (i, n) => { const w = rawHours.slice(i - n, i).map(agg); return { upper: Math.max(...w.map(c => c.high)), lower: Math.min(...w.map(c => c.low)) }; };
  function verify(t) {
    const long = t.direction === 'LONG', si = rawIdx.get(t.signalTime - H), fails = [];
    const sig = agg(rawHours[si]), ch = extremes(si, RULES.entryPeriod), entry = agg(t.entryTime);
    if (!near(ch.upper, t.upper) || !near(ch.lower, t.lower)) fails.push('channel');
    if (!(long ? sig.close > ch.upper : sig.close < ch.lower)) fails.push('signal close');
    if (rawIdx.get(t.entryTime) !== si + 1 || !near(entry.open, t.rawEntry) || !near(t.entryPrice, long ? entry.open + ONE.spread + ONE.slippage : entry.open - ONE.slippage)) fails.push('next-open entry');
    if (!near(rawAtr[si], t.atr) || !near(Math.abs(t.entryPrice - t.stop), RULES.atrMultiple * t.atr)) fails.push('ATR/stop');
    const x = exitInfo(t), c = agg(x.candle.t), xi = rawIdx.get(c.t);
    if (x.type === 'channel') {
      const prev = agg(rawHours[xi - 1]), ex = extremes(xi - 1, RULES.exitPeriod);
      if (!(long ? prev.close < ex.lower : prev.close > ex.upper) || !near(t.exitPrice, long ? c.open - ONE.slippage : c.open + ONE.spread + ONE.slippage)) fails.push('channel exit');
    } else if (x.type === 'intrabar') {
      if (!(long ? c.low <= t.stop : c.high + ONE.spread >= t.stop)) fails.push('stop not reached');
    }
    // the stop must not have been touched in an earlier hour of the trade
    for (let i = rawIdx.get(t.entryTime); i < xi; i++) { const k = agg(rawHours[i]); if (long ? k.low <= t.stop : k.high + ONE.spread >= t.stop) { fails.push('stop touched earlier'); break; } }
    return fails;
  }
  // 5-minute candles that should exist between two times but do not.
  const present = new Set(raw.list.map(c => c.t));
  const missing = (from, to) => { let n = 0; for (let t = from; t < to; t += 300) if (marketHour(Math.floor(t / H) * H) && !present.has(t)) n++; return n; };
  say('\n  FIFTEEN LARGEST WINNERS (1x), rebuilt and checked from the raw 5m rows');
  for (const t of best.slice(0, 15)) {
    const fails = verify(t), m = missing(t.entryTime, t.exitTime);
    say(`  ${iso(t.entryTime)} ${t.direction.padEnd(5)} entry ${f(t.entryPrice)} stop ${f(t.stop)} ATR ${f(t.atr)} dist ${f(t.risk)} (${f(t.risk / ONE.spread, 1)}x spread)`);
    say(`      exit ${iso(t.exitTime)} ${t.exitReason} held ${f(t.holdingHours, 0)}h net ${sg(t.netR)}R | ${fails.length ? 'FAILED: ' + fails.join(', ') : 'checks passed'} | missing 5m candles during trade: ${m}`);
  }
  const failed = closed('1x').map(t => [t, verify(t)]).filter(([, v]) => v.length);
  say(`\n  Same checks on all ${one.length} trades: ${failed.length} failed.`);
  for (const [t, v] of failed.slice(0, 20)) say(`    ${iso(t.entryTime)} ${t.direction}: ${v.join(', ')}`);

  // ---- 2. uncertainty --------------------------------------------------------------------------------------
  say('\n2. CONFIDENCE INTERVAL OF EXPECTANCY');
  say(`Percentile bootstrap, ${RESAMPLES} resamples, seed ${SEED} (mulberry32). "iid" resamples single trades; "block" resamples runs of ${BLOCK} consecutive trades, which keeps streaks.`);
  for (const k of ['1x', '1.5x']) {
    const r = [...closed(k)].sort((a, b) => a.exitTime - b.exitTime).map(t => t.netR), n = r.length;
    for (const [name, block] of [['iid', 1], ['block', BLOCK]]) {
      const rand = rng(SEED), means = [];
      for (let b = 0; b < RESAMPLES; b++) { let s = 0; for (let got = 0; got < n;) { const j = Math.floor(rand() * (n - block + 1)); for (let q = 0; q < block && got < n; q++, got++) s += r[j + q]; } means.push(s / n); }
      means.sort((a, b) => a - b);
      say(`  ${k.padEnd(4)} ${name.padEnd(5)} expectancy ${sg(mean(r), 3)}R, 95% interval ${sg(means[Math.floor(RESAMPLES * 0.025)], 3)}R to ${sg(means[Math.floor(RESAMPLES * 0.975)], 3)}R, share of resamples at or below 0: ${pct(means.filter(x => x <= 0).length, RESAMPLES)}`);
    }
  }
  const r = one.map(t => t.netR), m1 = mean(r);
  say(`  1x trade R: standard deviation ${f(Math.sqrt(sum(r.map(x => (x - m1) ** 2)) / (r.length - 1)), 3)}, median ${sg(median(r), 3)}, average winner ${sg(mean(r.filter(x => x > 0)), 3)}, average loser ${sg(mean(r.filter(x => x <= 0)), 3)}`);
  let streak = 0, worst = 0, eq = 0, peak = 0, peakTime = byExit[0].entryTime, longest = 0, longestFrom = peakTime, longestTo = peakTime, depth = 0, deep = null;
  for (const t of byExit) {
    streak = t.netR <= 0 ? streak + 1 : 0; worst = Math.max(worst, streak); eq += t.netR;
    if (deep && !deep.recovered && eq >= deep.peak) deep.recovered = t.exitTime;
    if (eq >= peak) { if (t.exitTime - peakTime > longest) { longest = t.exitTime - peakTime; longestFrom = peakTime; longestTo = t.exitTime; } peak = eq; peakTime = t.exitTime; }
    else if (peak - eq > depth) { depth = peak - eq; deep = { peak, from: peakTime, trough: t.exitTime, recovered: null }; }
  }
  const end = byExit.at(-1).exitTime; let ongoing = '';
  if (end - peakTime > longest) { longest = end - peakTime; longestFrom = peakTime; longestTo = end; ongoing = ' (not recovered)'; }
  say(`  Longest losing streak: ${worst} trades. Longest time below an equity peak: ${f(longest / DAY, 0)} days, ${iso(longestFrom)} to ${iso(longestTo)}${ongoing}.`);
  if (deep) say(`  Deepest drawdown ${f(depth)}R: peak ${iso(deep.from)}, trough ${iso(deep.trough)}, ${deep.recovered ? `recovered ${iso(deep.recovered)} (${f((deep.recovered - deep.from) / DAY, 0)} days)` : 'not recovered'}.`);

  // ---- 3. long bias ----------------------------------------------------------------------------------------
  say('\n3. LONG BIAS AND GOLD (1x)');
  const held = t => { const a = idx.get(t.entryTime), x = exitInfo(t); const b = idx.get(x.candle.t) + (x.type === 'intrabar' ? 1 : 0); return { a, b: Math.max(b, a + 1) }; };
  const state = new Array(candles.length).fill(null);
  for (const t of results['1x'].trades) { const { a, b } = held(t); for (let i = a; i < b && i < candles.length; i++) state[i] = t.direction; }
  say(`Share of the ${candles.length} 1H candles (market hours with data): long ${pct(state.filter(s => s === 'LONG').length, candles.length)}, short ${pct(state.filter(s => s === 'SHORT').length, candles.length)}, flat ${pct(state.filter(s => !s).length, candles.length)}`);
  say('  year  side   trades   win %    net R       PF');
  for (const y of [...years, 'TOTAL']) for (const side of ['LONG', 'SHORT']) {
    const s = stats(one.filter(t => t.direction === side && (y === 'TOTAL' || year(t.entryTime) === y)));
    say(`  ${String(y).padEnd(5)} ${side.padEnd(5)} ${col(s.n, 6)} ${col(f(s.winRate, 1), 7)} ${col(sg(s.net))} ${col(f(s.pf))}`);
  }
  const L = stats(one.filter(t => t.direction === 'LONG'));
  say(`Longs made ${sg(L.net)}R, which is ${pct(L.net, all.net)} of the total net profit; shorts made ${sg(all.net - L.net)}R.`);
  for (const y of [2022, 2023]) { const s = stats(one.filter(t => t.direction === 'LONG' && year(t.entryTime) === y)); say(`Longs in ${y}: ${sg(s.net)}R, ${s.net > 0 ? 'profitable' : 'not profitable'}.`); }
  say('\n  Gold buy and hold (first 1H open of the year to last close, same files):');
  for (const y of years) { const c = candles.filter(k => year(k.t) === y); say(`    ${y}: ${c[0].open.toFixed(2)} -> ${c.at(-1).close.toFixed(2)}  ${sg((c.at(-1).close / c[0].open - 1) * 100, 1)}%`); }
  say(`    total: ${candles[0].open.toFixed(2)} -> ${candles.at(-1).close.toFixed(2)}  ${sg((candles.at(-1).close / candles[0].open - 1) * 100, 1)}%`);
  // Method: log price moves before costs. Holding long for exactly the strategy's long hours IS the strategy's long
  // price move, so the comparison that matters is with holding gold for the same number of hours at other times.
  const move = t => { const x = exitInfo(t); return Math.log((x.type === 'intrabar' ? t.stop : x.candle.open) / t.rawEntry); };
  const total = Math.log(candles.at(-1).close / candles[0].open);
  say('\n  Were the long hours better than other hours? (price only, no costs, compounded)');
  say('  Placebo: the same number of trades with the same durations, placed at random times in the same year, ' + PLACEBO + ' times, seed ' + SEED + '.');
  for (const side of ['LONG', 'SHORT']) {
    const sign = side === 'LONG' ? 1 : -1, list = one.filter(t => t.direction === side);
    const actual = sum(list.map(t => sign * move(t))), hours = sum(list.map(t => held(t).b - held(t).a));
    const byYear = new Map(years.map(y => [y, candles.map((c, i) => i).filter(i => year(candles[i].t) === y)]));
    const specs = list.map(t => ({ y: year(t.entryTime), d: held(t).b - held(t).a }));
    const rand = rng(SEED), draws = [];
    for (let k = 0; k < PLACEBO; k++) draws.push(sum(specs.map(s => { const ids = byYear.get(s.y), i = ids[Math.floor(rand() * Math.max(1, ids.length - s.d))]; const j = Math.min(candles.length - 1, i + s.d); return sign * Math.log(candles[j].open / candles[i].open); })));
    draws.sort((a, b) => a - b);
    const p = x => (Math.exp(x) - 1) * 100;
    say(`  ${side}: strategy ${sg(p(actual), 1)}% | same share of gold's whole drift (${pct(hours, candles.length)} of hours) ${sg(p(sign * total * hours / candles.length), 1)}% | placebo median ${sg(p(median(draws)), 1)}%, 95% range ${sg(p(draws[Math.floor(PLACEBO * 0.025)]), 1)}% to ${sg(p(draws[Math.floor(PLACEBO * 0.975)]), 1)}% | strategy beats ${pct(draws.filter(x => x < actual).length, PLACEBO)} of placebos`);
  }

  // ---- 4. costs --------------------------------------------------------------------------------------------
  say('\n4. COST RECONCILIATION');
  say('Signals are selected independently at each level: each is a full separate run.');
  const key = t => `${t.direction}|${t.entryTime}`;
  const maps = Object.fromEntries(['0x', '1x', '1.5x'].map(k => [k, new Map(closed(k).map(t => [key(t), t]))]));
  const keys = new Set(Object.values(maps).flatMap(m => [...m.keys()]));
  const inAll = [...keys].filter(k => Object.values(maps).every(m => m.has(k))).length;
  say(`Entries common to all three runs: ${inAll}. Only in one run: ${Object.entries(maps).map(([n, m]) => `${n} ${[...m.keys()].filter(k => Object.entries(maps).every(([o, om]) => o === n || !om.has(k))).length}`).join(', ')}. In all runs together: ${keys.size}.`);
  say('R is 2 x ATR at the signal, so the R unit is the same at every level: the R-unit part is 0 by construction.');
  for (const [a, b] of [['0x', '1x'], ['1x', '1.5x']]) {
    const A = maps[a], B = maps[b];
    const same = [], changed = [], added = [], removed = [];
    for (const [k, t] of A) { const u = B.get(k); if (!u) removed.push(t); else (u.exitTime === t.exitTime && u.exitReason === t.exitReason ? same : changed).push([t, u]); }
    for (const [k, u] of B) if (!A.has(k)) added.push(u);
    const direct = sum(same.map(([t, u]) => t.netR - u.netR)), exits = sum(changed.map(([t, u]) => t.netR - u.netR));
    const gone = sum(removed.map(t => t.netR)), extra = sum(added.map(t => t.netR)), diff = sum(closed(a).map(t => t.netR)) - sum(closed(b).map(t => t.netR));
    say(`\n  ${a} -> ${b}: net falls by ${f(diff)}R; trades ${closed(a).length} -> ${closed(b).length}`);
    say(`    direct spread/slippage, ${same.length} trades with the same exit      ${col(sg(direct))}R`);
    say(`    changed exits, ${changed.length} trades (${changed.filter(([t, u]) => u.exitTime < t.exitTime).length} exit earlier)                  ${col(sg(exits))}R`);
    say(`    trades only in ${a}: ${removed.length} worth ${sg(gone)}R (lost)         ${col(sg(gone))}R`);
    say(`    trades only in ${b}: ${added.length} worth ${sg(extra)}R (gained)       ${col(sg(-extra))}R`);
    say(`    R unit                                                    +0.00R`);
    say(`    sum ${f(direct + exits + gone - extra)}R  (check against ${f(diff)}R)`);
  }
  say('\n  Why the count rises: the stop is 2 x ATR from the FILL. A worse fill moves the stop nearer to the market by spread plus slippage');
  say('  on both sides, so some trades stop sooner, which frees the strategy to take a later signal.');
  say('  Application: long entry open+s+p, stop when low <= stop, fill stop-p, channel exit open-p.');
  say('               short entry open-p, stop when high+s >= stop, fill stop+p, channel exit open+s+p. Gap: that side\'s open fill.');
  const shifted = run(candles.map(c => ({ t: c.t, open: c.open - 0.15, high: c.high - 0.15, low: c.low - 0.15, close: c.close - 0.15 })), at(1)).trades.filter(t => t.exitReason !== 'open_at_end');
  say(`  Price type: if the candles are mid, bid is 0.15 lower. Rerun on bid: ${shifted.length} trades, ${sg(sum(shifted.map(t => t.netR)))}R, against ${one.length} and ${sg(all.net)}R as run.`);
  const reopen = one.filter(t => !candles[idx.get(t.entryTime) - 1] || t.entryTime - candles[idx.get(t.entryTime) - 1].t > H);
  say(`  Entries on the first candle after a closure or hole, where real spreads are often wider: ${reopen.length}, net ${sg(sum(reopen.map(t => t.netR)))}R.`);

  // ---- 5. data ---------------------------------------------------------------------------------------------
  say('\n5. DATA CONSTRUCTION');
  say('1H candles: grouped by UTC clock hour of the 5m open time; open = first 5m open, high/low = extremes, close = last 5m close.');
  say(`Raw rows ${raw.rows}; weekend-closure rows dropped ${raw.weekend}; duplicate timestamps ${raw.duplicates} (one row kept).`);
  say('  year  5m present  5m missing  1H present  1H missing  1H incomplete   (expected = market-open hours; holidays count as missing)');
  for (const y of years) {
    const from = Math.max(five[0].t, Date.UTC(y, 0, 1) / 1000), to = Math.min(five.at(-1).t + 300, Date.UTC(y + 1, 0, 1) / 1000);
    let h = 0; for (let t = Math.floor(from / H) * H; t < to; t += H) if (marketHour(t) && !rawHour.has(t)) h++;
    const hrs = rawHours.filter(t => year(t) === y);
    say(`  ${y}  ${col(raw.list.filter(c => year(c.t) === y).length, 10)}  ${col(missing(from, to), 10)}  ${col(hrs.length, 10)}  ${col(h, 10)}  ${col(hrs.filter(t => marketHour(t) && rawHour.get(t).length < 12).length, 13)}`);
  }
  const old = gaps.filter(g => year(g.from) <= 2023);
  say(`\n  Gaps over 2 hours inside trading days in 2022-2023, as the loader reports them: ${old.length}`);
  say('  (The loader also reports a weekend as a gap when Friday data ends before 16:00 New York. Those over 2000 min are marked.)');
  for (const g of old) say(`    ${iso(g.from)} -> ${iso(g.to)}  ${g.durationMinutes} min${g.durationMinutes > 2000 ? '  (spans a weekend)' : ''}`);
  say(`  Same, 2024-2026: ${gaps.length - old.length}`);
  // A hole is over 2 hours of MARKET-OPEN time with no 5m candle. Closed hours do not count.
  const holes = []; let run5 = null;
  const flush = () => { if (run5 && run5.n > 24) holes.push(run5); run5 = null; };
  for (let t = five[0].t; t <= five.at(-1).t; t += 300) {
    if (!marketHour(Math.floor(t / H) * H)) continue;
    if (present.has(t)) flush(); else if (run5) { run5.n++; run5.to = t + 300; } else run5 = { from: t, to: t + 300, n: 1 };
  }
  flush();
  say(`\n  Holes of more than 2 hours of market-open time: ${holes.length} (${years.map(y => `${y}: ${holes.filter(g => year(g.from) === y).length}`).join(', ')}). Those of 12 hours or more:`);
  for (const g of holes.filter(g => g.n >= 144)) say(`    ${iso(g.from)} -> ${iso(g.to)}  ${f(g.n / 12, 1)} market hours missing`);
  const during = one.filter(t => holes.some(g => g.from < t.exitTime && g.to > t.entryTime));
  const rest = one.filter(t => !during.includes(t));
  const afterHole = time => holes.some(g => Math.floor(g.to / H) * H === Math.floor(time / H) * H);
  say(`\n  Trades open across a hole: ${during.length} of ${one.length}, net ${sg(sum(during.map(t => t.netR)))}R. On the first hour after one: entries ${one.filter(t => afterHole(t.entryTime)).length}, stops ${one.filter(t => t.exitReason === 'stop' && afterHole(exitInfo(t).candle.t)).length}, channel exits ${one.filter(t => t.exitReason === 'channel_exit' && afterHole(exitInfo(t).candle.t)).length}.`);
  const clean = stats(rest);
  say(`  SENSITIVITY ONLY, without those trades: ${clean.n} trades, ${sg(clean.net)}R, expectancy ${sg(clean.exp, 3)}R, PF ${f(clean.pf)}.`);
  say(`  Read with care: median holding is ${f(median(during.map(t => t.holdingHours)), 0)}h for the removed trades and ${f(median(rest.map(t => t.holdingHours)), 0)}h for the others. Longer trades are both more likely to meet a hole and more likely to be winners.`);
  const cut = Math.floor(candles.length / 2), limit = candles[cut - 1].t;
  const done = list => JSON.stringify(list.filter(t => t.exitReason !== 'open_at_end' && t.exitTime <= limit).map(t => [t.direction, t.entryTime, t.exitTime, t.netR]));
  const future = candles.filter(c => rawHour.get(c.t)?.some(x => x.t < c.t || x.t >= c.t + H)).length;
  say(`  Lookahead: candles holding a 5m row from outside their hour: ${future}. Cutting the data in half changes an earlier trade: ${done(results['1x'].trades) === done(run(candles.slice(0, cut), at(1)).trades) ? 'no' : 'YES'}.`);

  // ---- 6. execution ----------------------------------------------------------------------------------------
  say('\n6. EXECUTION (1x). One example of each kind, with the 1H candles used');
  const bar = c => `${iso(c.t)} O ${f(c.open)} H ${f(c.high)} L ${f(c.low)} C ${f(c.close)}`;
  for (const [type, side] of [['channel', 'LONG'], ['channel', 'SHORT'], ['intrabar', 'LONG'], ['intrabar', 'SHORT'], ['gap', 'LONG'], ['gap', 'SHORT']]) {
    const t = one.find(q => q.direction === side && exitInfo(q).type === type);
    if (!t) { say(`  ${type} ${side}: none in the data`); continue; }
    say(`  ${type.toUpperCase()} ${side}: channel ${f(t.lower)}-${f(t.upper)}, ATR ${f(t.atr)}, stop ${f(t.stop)}`);
    say(`     signal ${bar(candles[idx.get(t.signalTime - H)])}`);
    say(`     entry  ${bar(candles[idx.get(t.entryTime)])}  -> filled ${f(t.entryPrice)}`);
    say(`     exit   ${bar(exitInfo(t).candle)}  -> filled ${f(t.exitPrice)} (${sg(t.netR)}R)`);
  }
  say('  Stops are checked on the 1H high and low. There is no target, and a channel exit fills at the NEXT open, so a stop touched in the');
  say('  same hour always comes first: no order-inside-the-candle assumption changes the result. Check against the 5m path:');
  let worse = 0, lost = 0;
  for (const t of one.filter(q => exitInfo(q).type === 'intrabar')) {
    const long = t.direction === 'LONG', s = ONE.spread;
    const first = rawHour.get(exitInfo(t).candle.t).find(c => (long ? c.low <= t.stop : c.high + s >= t.stop));
    if (first && (long ? first.open < t.stop : first.open + s > t.stop)) { worse++; lost += Math.abs((long ? first.open : first.open + s) - t.stop) / t.risk; }
  }
  say(`  Stops where a 5m candle had already opened beyond the stop (a worse real fill than modelled): ${worse}, total ${f(lost, 3)}R.`);
  const weekendHeld = one.filter(t => { for (let d = t.entryTime; d < t.exitTime; d += H) if (new Date(d * 1000).getUTCDay() === 6) return true; return false; });
  const gapStops = one.filter(t => t.exitReason === 'stop' && exitInfo(t).type === 'gap');
  say(`  Held over a weekend: ${weekendHeld.length} trades, net ${sg(sum(weekendHeld.map(t => t.netR)))}R. Gap-through-stop exits: ${gapStops.length}. Worst five:`);
  for (const t of [...gapStops].sort((a, b) => a.netR - b.netR).slice(0, 5)) say(`    ${iso(t.exitTime)} ${t.direction} stop ${f(t.stop)} filled ${f(t.exitPrice)} = ${sg(t.netR)}R`);
  say('  Current candle excluded from its own channel: donchian/test.js "current candle is excluded from its own channel" (20) and');
  say('  "the 10-period channel excludes the current candle". ATR: "ATR uses only completed candles".');

  // ---- 7. frequency ----------------------------------------------------------------------------------------
  say('\n7. FREQUENCY AND HOLDING (1x)');
  const week = t => Math.floor((t - 3 * DAY) / (7 * DAY));
  say('  year  trades  data weeks  per week');
  for (const y of years) { const n = one.filter(t => year(t.entryTime) === y).length, w = new Set(candles.filter(c => year(c.t) === y).map(c => week(c.t))).size; say(`  ${y}  ${col(n, 6)}  ${col(w, 10)}  ${col(f(n / w), 8)}`); }
  const weeks = new Set(candles.map(c => week(c.t))).size, span = (candles.at(-1).t - candles[0].t) / (7 * DAY);
  say(`  Total: ${one.length} trades / ${weeks} data weeks (Sunday-to-Saturday weeks holding at least one candle) = ${f(one.length / weeks, 3)}.`);
  say(`  By elapsed time instead: ${one.length} / ${f(span, 1)} weeks = ${f(one.length / span, 3)}. A week split by New Year counts in both yearly rows.`);
  const hrs = one.map(t => t.holdingHours), top = one.reduce((a, t) => (t.holdingHours > a.holdingHours ? t : a));
  say(`  Holding, elapsed hours: mean ${f(mean(hrs), 1)}, median ${f(median(hrs), 1)}, longest ${f(top.holdingHours, 0)} (${top.direction} entered ${iso(top.entryTime)}).`);

  say(`\nBUG STATUS: ${failed.length || future ? 'CHECKS FAILED - see above. Do not rely on the result until resolved.' : 'no failed checks on these files.'}`);
  fs.mkdirSync('donchian/results', { recursive: true });
  fs.writeFileSync('donchian/results/audit-report.txt', out.join('\n') + '\n');
  console.log('\nSaved donchian/results/audit-report.txt');
}

main(process.argv.slice(2));
