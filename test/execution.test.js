// Order handling in the backtest and the live tracker.   node test/execution.test.js
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ren-exec-')), 't.db');
delete process.env.DATABASE_URL;
const { simulate } = require('../backtest/smc');
const { candleOutcome } = require('../outcomes');
const { summarize } = require('../research/stats');

let pass = 0, fail = 0;
const ok = (c, name, extra) => { if (c) pass++; else { fail++; console.log('FAIL', name, extra ?? ''); } };

const T0 = Date.parse('2026-03-11T09:00:00Z') / 1000;          // a Wednesday
const c = (i, open, high, low, close = open) => ({ t: T0 - 900 + i * 300, open, high, low, close });
// The first 15m close is after candle 2; the stand-in engine gives one order there.
const order = (direction, entry, stop, target) => () => ({ hasSetup: true, opportunityId: 'one', direction, entry, stopLoss: stop, takeProfit: target });
const buy = order('BUY', 100, 98, 106);
const flat = [c(0, 102, 102, 102), c(1, 102, 102, 102), c(2, 102, 102, 102)];
const run = (rest, opts = {}, analyzer = buy) => simulate([{ symbol: 'XAU/USD', candles: [...flat, ...rest] }], { analyzer, ...opts });

let r = run([c(3, 102, 102, 99.5, 101), c(4, 101, 107, 101, 106)]);
ok(r.length === 1 && r[0].reason === 'target' && r[0].r > 2.8 && r[0].r < 3, 'fill then target wins, less slippage', r[0]);

r = run([c(3, 102, 107, 101, 106), c(4, 106, 106, 99.5, 101), c(5, 101, 101, 97, 97)]);
ok(r.length === 0 && r.unfilled.targetFirst === 1, 'target before the fill cancels the order', r.unfilled);
ok(run([c(3, 102, 107, 101, 106), c(4, 106, 106, 99.5, 101), c(5, 101, 101, 97, 97)], { originalFills: true }).length === 1, 'original handling still filled it');

r = run([c(3, 102, 107, 99.5, 103)]);
ok(r.length === 0 && r.unfilled.targetFirst === 1, 'entry and target in one candle: no trade', r.unfilled);
r = run([c(3, 99.6, 107, 99.5, 103), c(4, 103, 106.5, 103, 106)]);
ok(r.length === 1 && r[0].reason === 'target', 'opened at the entry, so it filled first; target counts from the next candle', r[0]);

r = run([c(3, 102, 102, 97, 99)]);
ok(r.length === 1 && r[0].reason === 'stop (fill candle)' && r[0].r < -1, 'stop on the fill candle is a loss');

r = run([c(3, 102, 102, 99.5, 101), c(4, 101, 107, 97, 100)]);
ok(r[0].reason === 'stop', 'stop and target in one candle counts as the stop');

r = run([c(3, 102, 102, 99.5, 101), c(4, 95, 96, 94, 95)]);
ok(r[0].reason === 'stop' && r[0].r < -2.4, 'a gap through the stop exits at the open', r[0].r);
ok(run([c(3, 102, 102, 99.5, 101), c(4, 95, 96, 94, 95)], { originalFills: true })[0].r > -1.2, 'original handling ignored the gap');

r = run([{ ...c(3, 102, 102, 99.5, 101), t: T0 + 3 * 3600 }]);
ok(r.length === 0 && r.unfilled.expired === 1, 'an order 2 hours old has expired, even across missing candles', r.unfilled);

const sell = order('SELL', 100, 102, 94), low = [c(0, 98, 98, 98), c(1, 98, 98, 98), c(2, 98, 98, 98)];
r = simulate([{ symbol: 'XAU/USD', candles: [...low, c(3, 98, 100.1, 98, 99), c(4, 99, 101.8, 99, 101)] }], { analyzer: sell });
ok(r.length === 1 && r[0].reason === 'stop', 'the spread takes a sell to its stop', r[0]);
const free = run([c(3, 102, 102, 100.2, 101), c(4, 101, 107, 101, 106)], { costMultiplier: 0 });
ok(run([c(3, 102, 102, 100.2, 101), c(4, 101, 107, 101, 106)]).length === 0 && free.length === 0, 'price that never reaches the entry never fills');
ok(run([c(3, 102, 102, 99.9, 101), c(4, 101, 107, 101, 106)], { costMultiplier: 0 })[0].r === 3, 'no costs: exactly 3R');

// live tracker: the same rules
const at = t => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ');
const trade = { direction: 'BUY', entry: 100, stop_loss: 98, take_profit: 106, created_at: at(T0), opened_at: at(T0 + 600), context: '{"strategy":"playbook-v5"}' };
const k = (mins, open, high, low) => ({ time: T0 + mins * 60, open, high, low, close: open });
ok(candleOutcome(trade, [k(5, 102, 106.5, 101)]).outcome === 'expired', 'target reached before approval: no trade');
ok(candleOutcome(trade, [k(15, 102, 107, 99.5)]).outcome === 'expired', 'live: entry and target in one candle, no trade');
ok(candleOutcome(trade, [k(130, 102, 102, 99.5)]).outcome === 'expired', 'live: order expires after 2 hours');
ok(candleOutcome(trade, [k(15, 102, 102, 99.5), k(200, 101, 106.5, 101)]).outcome === 'hit_tp', 'live: a filled trade does not expire');

// statistics
const s = summarize([2, -1, -1, 2, -1, -1, 2, -1]);
ok(s.netR === 1 && s.maxDrawdownR === 2 && Math.abs(s.profitFactor - 1.2) < 1e-9 && s.ci.low < 0 && s.ci.high > 0, 'expectancy, drawdown, profit factor, interval', s);
ok(summarize(Array(50).fill(1)).blockCi.low === 1, 'block bootstrap of identical results');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
