// node crt-tbs/test.js
const { RULES, to15m, groupDays, rangeFor, findSignal, execute, run } = require('./strategy');
let pass = 0, fail = 0;
const ok = (c, name, extra) => { if (c) { pass++; console.log('pass', name); } else { fail++; console.log('FAIL', name, extra ?? ''); } };

const FREE = { spread: 0, slippage: 0 }, COST = { spread: 0.3, slippage: 0.1 };
const T = Date.parse('2026-03-02T00:00:00Z') / 1000;                 // a Monday
const c = (i, open, high, low, close, day = 0) => ({ t: T + day * 86400 + i * 900, open, high, low, close });
const range = { pdh: 110, pdl: 100 };

// bullish: wick under PDL, close back above on the same candle
let f = findSignal([c(0, 102, 103, 99, 101)], range, 102, FREE);
ok(f.signal?.direction === 'BUY' && f.signal.stop === 98.99 && f.signal.target === 110, 'bullish setup triggers', f);
// bearish: wick over PDH, close back below on the next candle; stop above the highest of both wicks
f = findSignal([c(0, 108, 111, 107.5, 110.5), c(1, 110.5, 111.4, 108, 109)], range, 108, FREE);
ok(f.signal?.direction === 'SELL' && f.signal.index === 1 && f.signal.stop === 111.41 && f.signal.target === 100, 'bearish setup triggers', f);
ok(!findSignal([c(0, 108, 111, 108, 110.5), c(1, 110.5, 112, 110.2, 111), c(2, 111, 111.5, 108, 109)], range, 108, FREE).signal, 'no close back inside within two candles = no trade');
ok(!findSignal([c(0, 108, 109.9, 108, 109)], range, 108, FREE).signal, 'no sweep = no trade');
f = findSignal([c(0, 108, 111, 108, 110.5), c(1, 110.5, 110.8, 99, 109)], range, 108, FREE);
ok(!f.signal && f.outcome === 'ambiguous', 'both sides swept = no trade', f);
f = findSignal([c(0, 104, 111, 103, 103.5)], range, 104, FREE);
ok(!f.signal && f.notes.includes('skip_rr'), 'reward-to-risk below 1.5 = skip', f);
ok(findSignal([c(0, 99.5, 100, 98, 98.5)], range, 99.5, FREE).signal === null, 'a close outside is not a confirmation');

ok(!findSignal([c(0, 108, 111, 108, 110.5), c(3, 110.5, 110.8, 108, 109)], range, 108, FREE).signal, 'the confirmation window is time, not the next row');

// previous-day range and average range use completed days only
const flat = (day, low, high) => [c(0, low + 1, high, low, low + 1, day), c(1, low + 1, low + 2, low + 1, low + 1.5, day)];
const history = width => Array.from({ length: 22 }, (_, d) => d).filter(d => ![5, 6].includes(d % 7)).map(width);
const days = groupDays(history(d => flat(d, 100, 110)).flat());
ok(rangeFor(days, 13) === null, 'no range before 14 completed days');
const narrow = groupDays(history((d, i) => flat(d, 100, i === 13 ? 105 : 110)).flat());
ok(rangeFor(narrow, 14).wide === false, 'small previous-day range = skip');
const small = run(history((d, i) => (i === 13 ? flat(d, 100, 105) : i === 14 ? [c(0, 104, 106, 103, 104, d)] : flat(d, 100, 110))).flat(), COST);
ok(small.log[14].outcome === 'skip_small_range', 'the skip is logged');
const before = rangeFor(days, 14);
const changed = groupDays(history((d, i) => (i >= 14 ? flat(d, 50, 500) : flat(d, 100, 110))).flat());
ok(JSON.stringify(rangeFor(changed, 14)) === JSON.stringify(before) && before.pdh === 110 && before.pdl === 100, 'no lookahead: today and later days do not change PDH, PDL or the average');
const prefix = [c(0, 102, 103, 99, 101), c(1, 101, 130, 50, 120)];
ok(findSignal(prefix, range, 102, FREE).signal.stop === findSignal(prefix.slice(0, 1), range, 102, FREE).signal.stop, 'no lookahead: later candles do not change the entry');

// one trade a day, even when a second setup follows a stop out
const twice = [c(0, 102, 103, 99, 101, 30), c(1, 101, 101, 98, 98.5, 30), c(2, 98.5, 101, 98.5, 100.5, 30), c(3, 102, 103, 99, 101, 30), c(4, 101, 111, 101, 110, 30)];
const whole = run([...history(d => flat(d, 100, 110)).flat(), ...twice], FREE);
ok(whole.trades.length === 1 && whole.trades[0].exitReason === 'stop', 'one trade per day', whole.trades);

// execution
const buy = findSignal([c(0, 102, 103, 99, 101)], range, 102, FREE).signal;
let t = execute(buy, [c(0, 102, 103, 99, 101), c(1, 95, 96, 94, 95)], FREE);
ok(t.exitReason === 'stop' && t.exitPrice === 95 && t.netR < -2.9, 'gap through the stop exits at the open', t);
t = execute(buy, [c(0, 102, 103, 99, 101), c(1, 101, 111, 98, 105)], FREE);
ok(t.exitReason === 'stop', 'stop and target in one candle: stop first');
t = execute(buy, [c(0, 102, 103, 99, 101), c(1, 101, 110.5, 101, 110)], FREE);
ok(t.exitReason === 'target' && t.netR > 4, 'target');
t = execute(buy, [c(0, 102, 103, 99, 101), c(1, 101, 102, 100.5, 101.5)], COST);
ok(t.exitReason === 'end_of_day' && Math.abs(t.exitPrice - 101.4) < 1e-9 && Math.abs(t.costR - 0.5 / t.stopDistance) < 1e-9 && Math.abs(t.grossR - 0.5 / (101.4 - 98.99)) < 1e-3, 'end of day close and cost in R', t);
const sell = findSignal([c(0, 108, 111, 107, 109)], range, 108, COST).signal;
t = execute(sell, [c(0, 108, 111, 107, 109), c(1, 109, 110.8, 108, 109)], COST);
ok(t.exitReason === 'stop', 'the spread takes a short to its stop', t);
const k = (s, path, costs = COST) => execute(s, [c(0, 108, 111, 107, 109), path], costs);
let s1 = k(sell, c(1, 109, 111.5, 108, 111));
ok(Math.abs(s1.costR - 0.2 / s1.stopDistance) < 1e-9, 'short stopped: cost is slippage twice, no spread deducted', s1);
s1 = k(sell, c(1, 109, 109.2, 99, 100));
ok(s1.exitReason === 'target' && Math.abs(s1.costR - 0.1 / s1.stopDistance) < 1e-9, 'short at target: entry slippage only', s1);
s1 = k(sell, c(1, 109, 109.5, 108, 108.5));
ok(s1.exitReason === 'end_of_day' && Math.abs(s1.costR - 0.5 / s1.stopDistance) < 1e-9, 'short closed at end of day pays the spread', s1);

ok(to15m([{ t: T, open: 1, high: 2, low: 0.5, close: 1.5 }, { t: T + 300, open: 1.5, high: 3, low: 1, close: 2 }, { t: T - 7200, open: 9, high: 9, low: 9, close: 9 }]).length === 1, '5m builds 15m and Sunday is dropped');
ok(Object.isFrozen(RULES) && RULES.minRR === 1.5 && RULES.minRangeToAdr === 1 && RULES.adrDays === 14, 'rules are the frozen values');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
