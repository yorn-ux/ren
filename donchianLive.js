// Donchian breakout in the live app. Ren places no orders: she suggests entries and says when to close.
//
// Learning: every breakout is followed for each rule set below, approved or not, using candles since Ren
// started. Once the rule set in use and a rival both have MIN_TRADES closed trades, and the rival is clearly
// ahead, Ren switches and says so. She only chooses between these sets; she does not invent rules.
// DONCHIAN_AUTO_ADJUST=false stops her switching.
const db = require('./db');
const watchlist = require('./watchlist');
const { getCandles } = require('./indicators');
const { tradingCandles, isMarketOpenFor } = require('./marketHours');
const { costsFor, resolve } = require('./strategyConfig');
const { run, channel, atrSeries } = require('./donchian/strategy');

const STRATEGY = 'donchian-v1';
const VARIANTS = Object.freeze({
  standard: { entryPeriod: 20, exitPeriod: 10, atrMultiple: 2 },
  wideStop: { entryPeriod: 20, exitPeriod: 10, atrMultiple: 3 },
  slow: { entryPeriod: 40, exitPeriod: 20, atrMultiple: 2 },
  slowest: { entryPeriod: 55, exitPeriod: 20, atrMultiple: 2 },
});
const MIN_TRADES = 30;
const MIN_LEAD_R = 5;
const H1 = 3600;
const round = n => Math.round(n * 100) / 100;
const json = s => { try { return JSON.parse(s || '{}'); } catch (e) { return {}; } };

const getState = async key => (await db.get('SELECT value FROM state WHERE key = ?', key))?.value;
const setState = (key, value) => db.run('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value));
async function activeVariant() {
  const name = await getState('donchian:variant');
  return VARIANTS[name] ? name : 'standard';
}

async function hourly(symbol) {
  return tradingCandles(symbol, await getCandles(symbol, '1h', 1000))
    .map(c => ({ t: c.time, open: c.open, high: c.high, low: c.low, close: c.close }));
}
const split = (candles, now) => ({ closed: candles.filter(c => c.t + H1 <= now), forming: candles.find(c => c.t + H1 > now) });

// Pure: is there a breakout on the last completed candle, with no position already open under these rules?
function findSignal(candles, rules, costs, now) {
  const { closed, forming } = split(candles, now);
  if (closed.length < rules.entryPeriod + 20) return { hasSetup: false, message: 'not enough hourly candles yet.' };
  const { log, trades } = run(closed, costs, rules);
  const last = log.at(-1);
  if (!last || last.reason !== 'no_next_candle' || now - last.time >= H1) {
    const open = trades.at(-1)?.exitReason === 'open_at_end';
    return { hasSetup: false, message: open ? 'the last breakout is still running, so there is no new entry.' : 'no breakout on the last hourly close.' };
  }
  const long = last.direction === 'LONG';
  const at = forming ? forming.open : closed.at(-1).close;
  const entry = long ? at + costs.spread + costs.slippage : at - costs.slippage;
  const risk = rules.atrMultiple * atrSeries(closed).at(-1);
  return { hasSetup: true, direction: long ? 'BUY' : 'SELL', entry: round(entry), stopLoss: round(long ? entry - risk : entry + risk), signalTime: last.time };
}

async function signal(symbol, now = Date.now() / 1000) {
  const variant = await activeVariant();
  const rules = VARIANTS[variant];
  return { ...findSignal(await hourly(symbol), rules, costsFor(resolve(), symbol), now), variant, rules };
}

// Pure: has this trade reached its stop or its channel exit since the signal? Returns null while it is still open.
function follow(trade, candles, costs, now) {
  const { rules, signalTime } = json(trade.context);
  const long = trade.direction === 'BUY', entry = +trade.entry, stop = +trade.stop_loss;
  const risk = Math.abs(entry - stop);
  if (!rules || !(risk > 0)) return null;
  const done = (price, reason) => ({ reason, price: round(price), r: round((long ? price - entry : entry - price) / risk) });
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c.t < signalTime) continue;
    if (long ? c.open <= stop : c.open + costs.spread >= stop) return done(long ? c.open - costs.slippage : c.open + costs.spread + costs.slippage, 'stop');
    if (long ? c.low <= stop : c.high + costs.spread >= stop) return done(long ? stop - costs.slippage : stop + costs.slippage, 'stop');
    if (c.t + H1 > now) continue;                       // the channel exit needs a completed close
    const ch = channel(candles, i, rules.exitPeriod);
    if (ch && (long ? c.close < ch.lower : c.close > ch.upper)) {
      const at = candles[i + 1] ? candles[i + 1].open : c.close;
      return done(long ? at - costs.slippage : at + costs.spread + costs.slippage, 'channel exit');
    }
  }
  return null;
}

// Add the closed trades of every rule set to the ledger. Trades of one set never overlap, so anything that
// starts before the last recorded exit has been counted already.
async function recordShadow(symbol, candles, costs, start, now) {
  const { closed } = split(candles, now);
  for (const [variant, rules] of Object.entries(VARIANTS)) {
    let after = Number((await db.get('SELECT MAX(exit_time) AS t FROM donchian_trades WHERE variant = ? AND symbol = ?', variant, symbol))?.t) || 0;
    for (const t of run(closed, costs, rules).trades) {
      if (t.exitReason === 'open_at_end' || t.signalTime < start || t.signalTime < after) continue;
      await db.run('INSERT INTO donchian_trades (variant, symbol, signal_time, exit_time, direction, r) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
        variant, symbol, t.signalTime, t.exitTime, t.direction, t.netR);
      after = t.exitTime;
    }
  }
}

function stats(rows) {
  const total = rows.reduce((a, x) => a + Number(x.r), 0);
  return { trades: rows.length, wins: rows.filter(x => Number(x.r) > 0).length, totalR: round(total), averageR: rows.length ? round(total / rows.length) : null };
}

async function ledger(since) {
  const rows = await db.all('SELECT variant, r FROM donchian_trades WHERE signal_time >= ?', since);
  return Object.fromEntries(Object.keys(VARIANTS).map(v => [v, stats(rows.filter(x => x.variant === v))]));
}

// Switch rule sets when the evidence gathered since the last change says so. Returns the message, or null.
async function review(now = Date.now() / 1000) {
  if (process.env.DONCHIAN_AUTO_ADJUST === 'false') return null;
  const since = Number(await getState('donchian:since'));
  const table = await ledger(since || 0);
  const current = await activeVariant(), mine = table[current];
  if (mine.trades < MIN_TRADES) return null;
  const best = Object.entries(table)
    .filter(([v, s]) => v !== current && s.trades >= MIN_TRADES && s.averageR > 0 && s.averageR > mine.averageR && s.totalR >= mine.totalR + MIN_LEAD_R)
    .sort((a, b) => b[1].totalR - a[1].totalR)[0];
  if (!best) return null;
  const [name, s] = best, r = VARIANTS[name];
  await setState('donchian:variant', name);
  await setState('donchian:since', Math.floor(now));
  return `I changed my Donchian rules from ${current} to ${name} (${r.entryPeriod}-hour breakout, ${r.exitPeriod}-hour exit, stop ${r.atrMultiple} ATR). Since the last change it made ${s.totalR}R in ${s.trades} followed trades, against ${mine.totalR}R in ${mine.trades}. That is a small sample and may be luck.`;
}

// Called on every scan: close finished trades, expire old signals, record results, then review the rules.
async function update({ candlesFor = hourly, now = Date.now() / 1000 } = {}) {
  let start = Number(await getState('donchian:start'));
  if (!start) {
    start = Math.floor(now);
    await setState('donchian:start', start);
    await setState('donchian:since', start);
  }
  const closed = [], expired = [];
  const mine = await db.all(`SELECT * FROM trades WHERE status IN ('pending_approval', 'approved', 'open') AND context LIKE '%"strategy":"donchian%'`);
  for (const { symbol } of watchlist) {
    if (!isMarketOpenFor(symbol)) continue;
    try {
      const candles = await candlesFor(symbol);
      const costs = costsFor(resolve(), symbol);
      await recordShadow(symbol, candles, costs, start, now);
      for (const t of mine.filter(x => x.symbol === symbol)) {
        if (t.status === 'pending_approval') {
          if (now - json(t.context).signalTime < H1) continue;
          const changed = await db.run("UPDATE trades SET status = 'expired', closed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending_approval'", t.id);
          if (changed.changes) expired.push({ userId: t.user_id, text: `${t.name} ${t.direction} breakout was not approved within an hour` });
          continue;
        }
        const out = follow(t, candles, costs, now);
        if (!out) continue;
        const changed = await db.run("UPDATE trades SET status = ?, result_r = ?, closed_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('approved', 'open')",
          out.r > 0 ? 'hit_tp' : 'hit_sl', out.r, t.id);
        if (changed.changes) closed.push({ userId: t.user_id, text: `${t.name} ${t.direction}: ${out.reason} at ${out.price}, ${out.r > 0 ? '+' : ''}${out.r}R. Close it now if you still hold it` });
      }
    } catch (e) { console.log(`Donchian update for ${symbol} failed: ${e.message}`); }
  }
  return { closed, expired, change: await review(now) };
}

async function summary() {
  const current = await activeVariant();
  return {
    ruleSetInUse: { name: current, ...VARIANTS[current] },
    followedSinceLastChange: await ledger(Number(await getState('donchian:since')) || 0),
    howItAdjusts: `Needs ${MIN_TRADES} closed trades for both the set in use and a rival, and a lead of ${MIN_LEAD_R}R. Followed trades include ones not taken, use assumed costs and ignore overnight fees.`,
  };
}

module.exports = { STRATEGY, VARIANTS, MIN_TRADES, findSignal, follow, recordShadow, review, update, signal, summary, activeVariant };
