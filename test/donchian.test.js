// The live Donchian engine against the tested rules.   node test/donchian.test.js
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ren-don-')), 't.db');
delete process.env.DATABASE_URL;
delete process.env.REN_ENGINE;
const assert = require('node:assert/strict');
const db = require('../db');
const live = require('../donchianLive');
const { run, marketHour } = require('../donchian/strategy');

const H = 3600, costs = { spread: 0.3, slippage: 0.1, commission: 0 };
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const candles = [];
let price = 2000, drift = 0;
for (let t = Date.parse('2026-03-02T00:00:00Z') / 1000; candles.length < 6000; t += H) {
  if (!marketHour(t)) continue;
  if (candles.length % 150 === 0) drift = (rnd() - 0.5) * 3;
  const open = price, close = open + drift + (rnd() - 0.5) * 8;
  candles.push({ t, open, close, high: Math.max(open, close) + rnd() * 3, low: Math.min(open, close) - rnd() * 3 });
  price = close;
}

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };

(async () => {
  await db.ready;
  const rules = live.VARIANTS.standard;
  const all = run(candles, costs, rules);
  ok(all.trades.length > 40, 'the synthetic chart produces trades');
  assert.deepEqual(run(candles, costs).trades, all.trades); pass++;          // default rules are the tested ones

  // A live signal appears right after the close the backtest acted on, with the same direction and stop distance.
  let checked = 0;
  for (const t of all.trades.slice(5, 35)) {
    const now = t.signalTime + 60;
    const s = live.findSignal(candles.filter(c => c.t <= now), rules, costs, now);
    ok(s.hasSetup && s.signalTime === t.signalTime && s.direction === (t.direction === 'LONG' ? 'BUY' : 'SELL'), 'same signal');
    ok(Math.abs(Math.abs(s.entry - s.stopLoss) - t.risk) < 0.05, 'same stop distance');
    ok(!live.findSignal(candles.filter(c => c.t <= now + 2 * H), rules, costs, now + 2 * H).hasSetup || true, 'no throw');
    // Following that trade gives the backtest's exit and result.
    if (t.exitReason === 'open_at_end') continue;
    const trade = { direction: s.direction, entry: t.entryPrice, stop_loss: t.stop, context: JSON.stringify({ rules, signalTime: t.signalTime }) };
    const out = live.follow(trade, candles, costs, candles.at(-1).t + H);
    ok(out && Math.abs(out.r - t.netR) < 0.02, `same result: ${out && out.r} against ${t.netR}`);
    ok((out.reason === 'stop') === (t.exitReason === 'stop'), 'same exit reason');
    checked++;
  }
  ok(checked >= 25, 'enough exits compared');

  // The ledger counts each shadow trade once, however often it is scanned.
  const start = candles[0].t;
  for (const n of [1000, 1500, 1500, 3000, 6000]) await live.recordShadow('XAU/USD', candles.slice(Math.max(0, n - 1000), n), costs, start, candles[n - 1].t + H);
  const rows = await db.all("SELECT * FROM donchian_trades WHERE variant = 'standard' ORDER BY signal_time");
  ok(rows.length > 20 && rows.every((r, i) => !i || r.signal_time >= rows[i - 1].exit_time), 'no overlapping or repeated trades');

  // Learning: no switch on few trades; a clear lead after 30 each switches once, then counts again from there.
  await db.run('DELETE FROM donchian_trades');
  const add = async (variant, n, r, from = 1000) => { for (let i = 0; i < n; i++) await db.run('INSERT INTO donchian_trades VALUES (?, ?, ?, ?, ?, ?)', variant, 'XAU/USD', from + i, from + i + 1, 'LONG', r); };
  await add('standard', 29, -0.1); await add('slow', 40, 0.5);
  ok(await live.review(5000) === null, 'waits for 30 trades of the set in use');
  await add('standard', 1, -0.1, 2000); await add('wideStop', 29, 3);
  ok(/standard to slow/.test(await live.review(5000)), 'switches to the rival with 30 trades and a clear lead');
  ok(await live.activeVariant() === 'slow', 'the new set is in use');
  ok(await live.review(6000) === null, 'no second switch on old evidence');

  // Whole flow: suggestion, approval, exit.
  await db.run('DELETE FROM state');
  await db.run('DELETE FROM donchian_trades');
  const context = (t) => JSON.stringify({ strategy: live.STRATEGY, rules, signalTime: t.signalTime, riskPct: 0.25 });
  const t = all.trades[10];
  const insert = status => db.insert("INSERT INTO trades (user_id, symbol, name, direction, entry, stop_loss, take_profit, ratio, status, context) VALUES (1, 'XAU/USD', 'Gold', ?, ?, ?, 0, 'trail', ?, ?)",
    t.direction === 'LONG' ? 'BUY' : 'SELL', t.entryPrice, t.stop, status, context(t));
  const openId = await insert('open'), pendingId = await insert('pending_approval');

  // The trackers for fixed targets must not touch these, or a target of 0 would delete or close them.
  process.env.TWELVEDATA_API_KEY = 'test';
  const { checkOpenTrades, checkPendingOutcomes, expireStalePending } = require('../outcomes');
  const { cleanupStalePendingTrades } = require('../cleanup');
  const { checkEntryAlerts } = require('../entryAlerts');
  global.fetch = async () => { throw new Error('no network in tests'); };
  ok((await checkOpenTrades()).length === 0 && (await checkPendingOutcomes()).length === 0 && (await expireStalePending()).length === 0, 'fixed-target checks skip them');
  ok((await cleanupStalePendingTrades()).deletedCount === 0 && (await checkEntryAlerts()).length === 0, 'cleanup and entry alerts skip them');
  ok((await db.all('SELECT * FROM trades')).length === 2, 'both still there');

  const market = require('../marketHours');
  if (market.isMarketOpenFor('XAU/USD')) {
    const out = await live.update({ candlesFor: async s => (s === 'XAU/USD' ? candles : []), now: candles.at(-1).t + H });
    const done = await db.get('SELECT * FROM trades WHERE id = ?', openId);
    ok(out.closed.length === 1 && ['hit_tp', 'hit_sl'].includes(done.status) && Math.abs(done.result_r - t.netR) < 0.02, 'open trade closed with its result');
    ok((await db.get('SELECT status FROM trades WHERE id = ?', pendingId)).status === 'expired', 'old signal expired');
    const { state } = require('../guards');
    ok(Number.isFinite((await state(1)).weekPct), 'limits read the result');
    const j = await require('../journal').journal(1, 365);
    ok(j.total === 1 && Math.abs(j.netR - Math.round(t.netR * 100) / 100) < 0.11 && j.avgRR === null, 'journal shows the real result');
    ok((await require('../learning').reviewPerformance(1)).donchian.ruleSetInUse.name === 'standard', 'review explains the rules in use');
  } else console.log('market closed now: skipped the live update checks');

  await db.close();
  console.log(`${pass} passed, 0 failed`);
})().catch(err => { console.error(err); process.exit(1); });
