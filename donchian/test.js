// Tests for Donchian Breakout 1H.   node donchian/test.js
const { RULES, to1h, channel, atrSeries, nextMarketHour, run } = require('./strategy');
let pass = 0, fail = 0;
const test = (name, ok, info) => { if (ok) { pass++; console.log('pass', name); } else { fail++; console.log('FAIL', name, info === undefined ? '' : JSON.stringify(info)); } };
const near = (a, b) => Math.abs(a - b) < 1e-9;
const T0 = Date.parse('2026-03-02T00:00:00Z') / 1000;          // a Monday
const c = (i, o, h, l, cl) => ({ t: T0 + i * 3600, open: o, high: h, low: l, close: cl });
const quiet = n => Array.from({ length: n }, (_, i) => c(i, 100, 101, 99, 100));   // channel 99..101, ATR 2
const costs = { spread: 0.3, slippage: 0.1 };
// after 20 quiet candles, candle 20 is the signal, candle 21 the entry
const long = (...after) => [...quiet(20), c(20, 100, 102, 100, 101.5), c(21, 101.6, 102, 101, 101.8), ...after];
const short = (...after) => [...quiet(20), c(20, 100, 100, 98, 98.5), c(21, 98.4, 99, 98, 98.2), ...after];

let t = run(long(), costs).trades[0];
test('long breakout signal and next-open entry', t && t.direction === 'LONG' && t.entryTime === T0 + 21 * 3600 && near(t.entryPrice, 101.6 + 0.4), t);
let s = run(short(), costs).trades[0];
test('short breakout signal and next-open entry', s && s.direction === 'SHORT' && s.entryTime === T0 + 21 * 3600 && near(s.entryPrice, 98.4 - 0.1), s);
test('current candle is excluded from its own channel', channel(long(), 20, 20).upper === 101 && t.upper === 101 && t.lower === 99);
test('a close equal to the channel is not a breakout', run([...quiet(20), c(20, 100, 101, 100, 101), c(21, 101, 101, 100, 100)], costs).trades.length === 0);
const wild = long(); wild[21] = c(21, 101.6, 140, 101, 130);
test('ATR uses only completed candles (the entry candle cannot change it)', near(run(wild, costs).trades[0].atr, t.atr) && near(t.atr, atrSeries(long().slice(0, 21))[20]), [t.atr]);
test('ATR is Wilder: previous x 13 plus the new true range, over 14', near(atrSeries(long())[20], (2 * 13 + 2) / 14) && atrSeries(quiet(20))[13] === null && atrSeries(quiet(20))[14] === 2);
test('stop distance is 2 x ATR', near(t.entryPrice - t.stop, 2 * t.atr) && near(s.stop - s.entryPrice, 2 * s.atr));

// channel exits
const rise = [...long(), ...[22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32].map(i => c(i, 102 + (i - 22), 103.5 + (i - 22), 101.5 + (i - 22), 103 + (i - 22)))];
const exitLong = [...rise, c(33, 112, 112, 100, 101)];          // closes under the lows of the 10 candles before it
let x = run([...exitLong, c(34, 100.5, 101, 100, 100.5)], costs).trades[0];
test('long exit on a close below the 10-period low, at the next open', x.exitReason === 'channel_exit' && x.exitTime === T0 + 34 * 3600 && near(x.exitPrice, 100.5 - 0.1), x);
const fall = [...short(), ...[22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32].map(i => c(i, 98 - (i - 22), 98.5 - (i - 22), 96.5 - (i - 22), 97 - (i - 22)))];
let y = run([...fall, c(33, 88, 99.5, 88, 99), c(34, 99.2, 100, 99, 99.5)], costs).trades[0];
test('short exit on a close above the 10-period high, at the next open', y.exitReason === 'channel_exit' && y.exitTime === T0 + 34 * 3600 && near(y.exitPrice, 99.2 + 0.4), y);
test('the 10-period channel excludes the current candle', channel([...rise, c(33, 112, 112, 80, 101)], 33, RULES.exitPeriod).lower === 102.5);
test('no second position while one is open', run(rise, costs).trades.length === 1);

// the candle on which the long is closed also breaks the 20-period low: no flip from it
const flip = run([...exitLong, c(34, 100.5, 101, 90, 90), c(35, 90, 101, 89, 100)], costs);
test('no direct flip on the exit candle', flip.trades.length === 1 && flip.trades[0].exitReason === 'channel_exit' && flip.log.length === 0, flip.trades);
const later = run([...exitLong, c(34, 100.5, 101, 90, 90), c(35, 90, 90, 85, 85), c(36, 85, 86, 84, 85)], costs);
test('a fresh breakout after the exit candle is taken', later.trades.length === 2 && later.trades[0].exitReason === 'channel_exit' && later.trades[1].direction === 'SHORT' && later.trades[1].entryTime === T0 + 36 * 3600, later.trades);

// stops
let g = run(long(c(22, 90, 91, 89, 90)), costs).trades[0];
test('gap through the stop exits at the open, less slippage', g.exitReason === 'stop' && near(g.exitPrice, 90 - 0.1) && g.netR < -1, g);
let gs = run(short(c(22, 110, 111, 109, 110)), costs).trades[0];
test('short gap through the stop exits at the ask open plus slippage', gs.exitReason === 'stop' && near(gs.exitPrice, 110 + 0.4), gs);
let h = run(long(c(22, 101, 101.2, 95, 96)), costs).trades[0];
test('stop touched inside a candle exits at the stop less slippage', h.exitReason === 'stop' && near(h.exitPrice, h.stop - 0.1), h);
const touch = s.stop - 0.2;
test('the spread takes a short to its stop', run(short(c(22, 98.2, touch, 98, 98.5)), costs).trades[0].exitReason === 'stop' && run(short(c(22, 98.2, touch, 98, 98.5)), { spread: 0, slippage: 0 }).trades[0].exitReason !== 'stop');
test('zero costs means zero cost in R', run(long(c(22, 101, 101.2, 95, 96)), { spread: 0, slippage: 0 }).trades[0].costR === 0);
test('long stopped: cost is spread plus two slippages', near(h.costR * h.risk, 0.5), h.costR * h.risk);

// missing candles and data end
const holed = long(); holed[21] = c(23, 101.6, 102, 101, 101.8);
const m = run(holed, costs);
test('missing entry candle skips the trade and logs it', m.trades.length === 0 && m.log[0].reason === 'entry_candle_missing', m.log);
const e = run(long().slice(0, 21), costs);
test('no next candle skips the trade and logs it', e.trades.length === 0 && e.log[0].reason === 'no_next_candle');
test('a position open at data end is labelled', t.exitReason === 'open_at_end');
const at = v => Date.parse(v) / 1000;
test('daily break and weekend are not missing candles', nextMarketHour(at('2026-03-02T21:00:00Z')) === at('2026-03-02T23:00:00Z') && nextMarketHour(at('2026-03-06T21:00:00Z')) === at('2026-03-08T22:00:00Z'));
test('5m candles build 1h candles', (() => { const q = to1h([0, 1, 2].map(i => ({ t: T0 + i * 300, open: 1 + i, high: 5 + i, low: 0.5, close: 2 + i }))); return q.length === 1 && q[0].open === 1 && q[0].high === 7 && q[0].close === 4; })());
// cutting the data short must not change any trade that had already closed
let seed = 5; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
let p = 2000; const walk = Array.from({ length: 1500 }, (_, i) => { const o = p; p += (rnd() - 0.5) * 8; return c(i, o, Math.max(o, p) + rnd() * 3, Math.min(o, p) - rnd() * 3, p); });
const done = list => JSON.stringify(list.filter(q => q.exitReason !== 'open_at_end' && q.exitTime <= walk[999].t));
const whole = run(walk, costs).trades;
test('no lookahead: later candles change no earlier trade', done(whole) === done(run(walk.slice(0, 1000), costs).trades) && JSON.parse(done(whole)).length > 10);
test('rules are the frozen values', RULES.entryPeriod === 20 && RULES.exitPeriod === 10 && RULES.atrPeriod === 14 && RULES.atrMultiple === 2 && Object.isFrozen(RULES));
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
