const db = require('./db');
const { getCandles, getPrice } = require('./indicators');
const { isMarketOpenFor } = require('./marketHours');
const { costsFor, resolve } = require('./strategyConfig');
const { tradingCandles } = require('./marketHours');
const { TRACKED, FIXED_TARGET } = require('./strategyMarkers');

// --- Thresholds — must match strategies.js -------------------------------
const MAX_ENTRY_DISTANCE_PCT = 3.0;   // entry >3% from current price = too far
const MISSED_MOVE_PCT = 40;           // price >40% of the way to target = too late
const ORDER_SECONDS = 2 * 3600;       // a playbook v5 order not filled 2 hours after the signal is cancelled
const at = v => Date.parse(String(v || '').replace(' ', 'T') + (String(v || '').endsWith('Z') ? '' : 'Z'));

// Evaluate OHLC candles opened after the position became active. A candle that began before
// approval is excluded because its high/low may have occurred before the position existed.
//
// Rules (same as backtest/lib.js, so live scoring and backtests agree):
//  - an approved/open trade only starts once price has actually TOUCHED the entry; a target reached
//    before that is not a win ("expired", the trade never existed);
//  - on the candle that fills the entry only the stop can be judged (the target is not counted,
//    because the order of high and low inside the candle is unknown);
//  - if one candle reaches both stop and target, the stop is assumed first;
//  - spread is applied: buys fill at the ask and exit at the bid, sells the reverse.
// Pending (missed_) outcomes keep the old rule: no entry needed, they only record what price did.
function candleOutcome(trade, candles, prefix = '', spread = 0) {
  const startTime = trade.opened_at || trade.created_at;
  const created = Date.parse(String(startTime || '').replace(' ', 'T') + (String(startTime || '').endsWith('Z') ? '' : 'Z'));
  if (!Number.isFinite(created)) return null;
  const buy = trade.direction === 'BUY', entry = Number(trade.entry), stop = Number(trade.stop_loss), target = Number(trade.take_profit);
  const needsFill = !prefix && Number.isFinite(entry) && entry > 0;
  let filled = !needsFill;
  // Playbook v5 orders have a life: from the signal, not from the approval.
  const signal = needsFill && String(trade.context || '').includes('"strategy":"playbook-v5"') ? at(trade.created_at) : NaN;
  const deadline = Number.isFinite(signal) ? (signal + ORDER_SECONDS * 1000) / 1000 : Infinity;
  const done = (sl, candle) => {
    const outcome = prefix ? `${prefix}${sl ? 'sl' : 'tp'}` : `hit_${sl ? 'sl' : 'tp'}`;
    return { outcome, candle, hitPrice: sl ? stop : target };
  };
  for (const candle of candles) {
    if (!Number.isFinite(candle.time)) continue;
    if (candle.time * 1000 < created) {
      // Between signal and approval: if price already reached the target or stop, there is no trade left.
      if (Number.isFinite(signal) && candle.time * 1000 >= signal && (buy ? candle.high >= target || candle.low <= stop : candle.low + spread <= target || candle.high + spread >= stop))
        return { outcome: 'expired', candle, hitPrice: target, notFilled: true };
      continue;
    }
    if (!filled && candle.time >= deadline) return { outcome: 'expired', candle, hitPrice: entry, notFilled: true };
    const sl = buy ? candle.low <= stop : candle.high + spread >= stop;
    const tp = buy ? candle.high >= target : candle.low + spread <= target;
    if (!filled) {
      const touched = buy ? candle.low + spread <= entry && candle.high >= entry : candle.high >= entry && candle.low + spread <= entry;
      // Entry and target in one candle that did not open at the entry: the order is unknown, so no trade.
      const atOpen = buy ? candle.open + spread <= entry : candle.open >= entry;
      if (touched && tp && !atOpen && Number.isFinite(signal)) return { outcome: 'expired', candle, hitPrice: target, notFilled: true };
      if (!touched) {
        if (tp && !sl) return { outcome: 'expired', candle, hitPrice: target, notFilled: true };   // target came first: never entered
        if (sl && !tp) return { outcome: 'expired', candle, hitPrice: stop, notFilled: true };
        continue;
      }
      filled = true;
      if (sl) return done(true, candle);       // fill candle: only the stop can be judged
      continue;
    }
    if (!sl && !tp) continue;
    // Without lower-timeframe/tick data, conservatively assume the stop was reached first.
    return done(sl, candle);
  }
  return null;
}

// Checks APPROVED/OPEN trades — these count toward real performance stats.
async function checkOpenTrades() {
  const openTrades = await db.all(`SELECT * FROM trades WHERE status IN ('approved', 'open') AND ${FIXED_TARGET}`);
  const results = [];
  for (const trade of openTrades) {
    if (!isMarketOpenFor(trade.symbol)) continue;
    try {
      const candles = tradingCandles(trade.symbol, await getCandles(trade.symbol, '5m', 2000));
      const hit = candleOutcome(trade, candles, '', costsFor(resolve(), trade.symbol).spread);
      if (!hit) continue;
      const changed = await db.run("UPDATE trades SET status = ?, closed_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('approved', 'open')", hit.outcome, trade.id);
      if (changed.changes) results.push({ id: trade.id, userId: trade.user_id, name: trade.name, ratio: trade.ratio, outcome: hit.outcome, currentPrice: hit.candle.close, hitPrice: hit.hitPrice, candleTime: hit.candle.time });
    } catch (err) { console.log(`Failed checking ${trade.name}: ${err.message}`); }
  }
  return results;
}

// Pending setups are tracked as missed outcomes, never included in acted-upon performance.
async function checkPendingOutcomes() {
  const pending = await db.all(`SELECT * FROM trades WHERE status = 'pending_approval' AND ${FIXED_TARGET}`);
  const results = [];
  for (const trade of pending) {
    if (!isMarketOpenFor(trade.symbol)) continue;
    try {
      const candles = await getCandles(trade.symbol, '15m', 600);
      const hit = candleOutcome(trade, candles, 'missed_');
      if (!hit) continue;
      const changed = await db.run("UPDATE trades SET status = ?, closed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending_approval'", hit.outcome, trade.id);
      if (changed.changes) results.push({ id: trade.id, userId: trade.user_id, name: trade.name, ratio: trade.ratio, outcome: hit.outcome, currentPrice: hit.candle.close, hitPrice: hit.hitPrice, candleTime: hit.candle.time });
    } catch (err) { console.log(`Failed checking pending ${trade.name}: ${err.message}`); }
  }
  return results;
}
// --- Expire stale pending trades -----------------------------------------
// A pending trade becomes stale when it can no longer be acted on:
//   1. Price is >=MISSED_MOVE_PCT of the way to target  -> too late
//   2. Entry is >MAX_ENTRY_DISTANCE_PCT from the price  -> too far
//
// A small move past entry does NOT expire it, so there is time to approve.
// Trades that reached stop or target are left for checkPendingOutcomes, which
// records them as missed_sl / missed_tp.
async function expireStalePending() {
  const pending = await db.all(`SELECT * FROM trades WHERE status = 'pending_approval' AND ${FIXED_TARGET}`);
  const expired = [];

  for (const trade of pending) {
    if (!isMarketOpenFor(trade.symbol)) continue;

    try {
      const currentPrice = await getPrice(trade.symbol);
      const entry = Number(trade.entry);
      const sl = Number(trade.stop_loss);
      const tp = Number(trade.take_profit);
      if (!currentPrice || !entry || !sl || !tp) continue;

      const isBuy = trade.direction === 'BUY';
      const reward = Math.abs(tp - entry);

      const distancePct = Math.abs(entry - currentPrice) / currentPrice * 100;
      const progressPct = isBuy
        ? (currentPrice - entry) / reward * 100
        : (entry - currentPrice) / reward * 100;

      const slHit = isBuy ? currentPrice <= sl : currentPrice >= sl;
      const tpHit = isBuy ? currentPrice >= tp : currentPrice <= tp;
      if (slHit || tpHit) continue;

      let reason = null;

      if (progressPct >= MISSED_MOVE_PCT) reason = `missed_move_${Math.round(progressPct)}pct`;
      else if (distancePct > MAX_ENTRY_DISTANCE_PCT) reason = 'too_far';

      if (reason) {
        await db.run("UPDATE trades SET status = 'expired', closed_at = CURRENT_TIMESTAMP WHERE id = ?", trade.id);

        expired.push({
          id: trade.id,
          userId: trade.user_id,
          name: trade.name,
          symbol: trade.symbol,
          mode: trade.mode,
          direction: trade.direction,
          entry,
          price: currentPrice,
          reason,
          distancePct: Math.round(distancePct * 100) / 100,
          progressPct: Math.round(progressPct),
        });
      }
    } catch (err) {
      console.log(`expireStalePending: ${trade.name} — ${err.message}`);
    }
  }

  return expired;
}

// Only counts hit_tp/hit_sl — missed_* and expired are excluded on purpose,
// since those were never actually taken and shouldn't affect the real,
// acted-upon track record.
async function getPerformanceStats(uid) {
  const closed = await db.all("SELECT * FROM trades WHERE user_id = ? AND status IN ('hit_tp', 'hit_sl') AND context LIKE ?", uid, '%"strategy":"playbook-v%');

  const stats = { '1:2': { wins: 0, losses: 0 }, '1:3': { wins: 0, losses: 0 } };

  for (const trade of closed) {
    if (!stats[trade.ratio]) continue;
    if (trade.status === 'hit_tp') stats[trade.ratio].wins++;
    else stats[trade.ratio].losses++;
  }

  const summary = {};
  for (const ratio of ['1:2', '1:3']) {
    const total = stats[ratio].wins + stats[ratio].losses;
    summary[ratio] = {
      wins: stats[ratio].wins,
      losses: stats[ratio].losses,
      total,
      winRate: total > 0 ? ((stats[ratio].wins / total) * 100).toFixed(1) + '%' : 'no data yet',
    };
  }

  return summary;
}

// Results kept apart by category (continuation, reversal, momentum), so one category's record never hides another's.
async function getPerformanceByCategory(uid) {
  const closed = await db.all("SELECT * FROM trades WHERE user_id = ? AND status IN ('hit_tp', 'hit_sl') AND context LIKE ?", uid, '%"strategy":"playbook-v%');
  const out = {};
  for (const t of closed) {
    let c = {}; try { c = JSON.parse(t.context || '{}'); } catch (e) {}
    const key = c.category || 'earlier rules';
    const row = out[key] || (out[key] = { wins: 0, losses: 0, total: 0 });
    row.total++; if (t.status === 'hit_tp') row.wins++; else row.losses++;
  }
  for (const row of Object.values(out)) row.winRate = ((row.wins / row.total) * 100).toFixed(1) + '%';
  return out;
}

module.exports = {
  candleOutcome,
  getPerformanceByCategory,
  checkOpenTrades,
  checkPendingOutcomes,
  expireStalePending,
  getPerformanceStats,
};
