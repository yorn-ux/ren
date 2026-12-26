// Outcome tracker: entry must be touched; fill candle judges only the stop; stop first on ambiguity; spread applied.
const { candleOutcome } = require('../outcomes');
let pass = 0, fail = 0; const ok = (c, m, x) => { if (c) pass++; else { fail++; console.log('FAIL', m, x || ''); } };
const t0 = Date.parse('2026-12-17T06:00:00Z') / 1000;
const bar = (i, o, h, l, c) => ({ time: t0 + i * 900, open: o, high: h, low: l, close: c });
const sell = { direction: 'SELL', entry: 100, stop_loss: 102, take_profit: 96, opened_at: '2026-12-17 06:00:00' };
const buy = { direction: 'BUY', entry: 100, stop_loss: 98, take_profit: 104, opened_at: '2026-12-17 06:00:00' };
// target reached before the entry was ever touched: not a win
ok(candleOutcome(sell, [bar(0, 99, 99.5, 95, 95.5)]).outcome === 'expired', 'target before entry is expired, not hit_tp');
// entry touched, then target on a later candle
ok(candleOutcome(sell, [bar(0, 99, 100.2, 98.8, 99.5), bar(1, 99.5, 99.6, 95.5, 96)]).outcome === 'hit_tp', 'fill then target = hit_tp');
// fill candle that also reaches the target: target not counted on the fill candle
ok(candleOutcome(sell, [bar(0, 99, 100.5, 95.5, 96)]) === null, 'target on the fill candle is not counted');
// fill candle that also hits the stop: loss
ok(candleOutcome(sell, [bar(0, 99, 102.5, 95.5, 96)]).outcome === 'hit_sl', 'stop on the fill candle counts');
// both stop and target on a later candle: stop first
ok(candleOutcome(sell, [bar(0, 99, 100.5, 98.5, 99), bar(1, 99, 102.5, 95.5, 99)]).outcome === 'hit_sl', 'stop and target in one candle = stop');
// the old spike case: entry touched, price spikes through the stop then falls to the target in the same candle
ok(candleOutcome(buy, [bar(0, 99.5, 100.5, 99.4, 100), bar(1, 100, 104.5, 97.5, 104)]).outcome === 'hit_sl', 'spike through the stop is a loss');
// spread: sell stop hit by ask (high + spread)
ok(candleOutcome(sell, [bar(0, 99, 100.5, 98.5, 99), bar(1, 99, 101.8, 98, 99)], '', 0.3).outcome === 'hit_sl', 'spread pushes a sell over its stop');
ok(candleOutcome(sell, [bar(0, 99, 100.5, 98.5, 99), bar(1, 99, 101.8, 98, 99)], '', 0) === null, 'without spread the same candle does not stop it');
// candle before approval ignored
ok(candleOutcome(sell, [{ ...bar(-1, 99, 103, 95, 99) }]) === null, 'candles before approval are ignored');
// pending (missed_) keeps the old no-entry-needed rule
ok(candleOutcome(sell, [bar(0, 99, 99.5, 95, 95.5)], 'missed_').outcome === 'missed_tp', 'missed_ outcomes do not need an entry');
console.log(`${pass} passed, ${fail} failed`); process.exitCode = fail ? 1 : 0;
