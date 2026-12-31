const db = require('./db');
const { getPrice } = require('./indicators');
const { isMarketOpenFor } = require('./marketHours');
const { FIXED_TARGET } = require('./strategyMarkers');

const REJECTED_RETENTION_HOURS = 24;

async function cleanupRejectedTrades() {
  const cutoff = new Date(Date.now() - REJECTED_RETENTION_HOURS * 60 * 60 * 1000)
    .toISOString().replace('T', ' ').slice(0, 19);

  const result = await db.run(
    `DELETE FROM trades WHERE status = 'rejected' AND closed_at IS NOT NULL AND closed_at < ?`, cutoff
  );

  return result.changes;
}

// Only removes pending trades where price is STILL inside the valid
// entry-to-target range (i.e., genuinely stale/abandoned, entry never
// filled, nothing resolved) — NOT trades that already hit missed_tp/missed_sl,
// since those are handled and recorded by checkPendingOutcomes first.
async function cleanupStalePendingTrades() {
  const pending = await db.all(`SELECT * FROM trades WHERE status = 'pending_approval' AND ${FIXED_TARGET}`);
  let deletedCount = 0;
  const deletedNames = [];

  for (const trade of pending) {
    if (!isMarketOpenFor(trade.symbol)) continue;

    try {
      const currentPrice = await getPrice(trade.symbol);
      const stopLoss = Number(trade.stop_loss);
      const takeProfit = Number(trade.take_profit);
      const isBuy = trade.direction === 'BUY';

      let isStale = false;
      if (isBuy) {
        isStale = currentPrice < stopLoss || currentPrice > takeProfit;
      } else {
        isStale = currentPrice > stopLoss || currentPrice < takeProfit;
      }

      if (isStale) {
        await db.run('DELETE FROM trades WHERE id = ?', trade.id);
        deletedCount++;
        deletedNames.push(trade.name);
      }
    } catch (err) {
      console.log(`Staleness check failed for ${trade.name}: ${err.message}`);
    }
  }

  return { deletedCount, deletedNames };
}

module.exports = { cleanupRejectedTrades, cleanupStalePendingTrades };
