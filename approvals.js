// Approving or rejecting a setup. Every call is limited to the user's own trades.
const db = require('./db');

function listPending(uid, mode) {
  return mode
    ? db.all("SELECT * FROM trades WHERE status = 'pending_approval' AND user_id = ? AND mode = ? ORDER BY id DESC", uid, mode.toLowerCase())
    : db.all("SELECT * FROM trades WHERE status = 'pending_approval' AND user_id = ? ORDER BY id DESC", uid);
}

async function approveTrade(uid, id) {
  const trade = await db.get("SELECT * FROM trades WHERE id = ? AND user_id = ? AND status = 'pending_approval'", id, uid);
  if (!trade) return { success: false, message: `No pending trade found with id ${id}` };
  await db.run("UPDATE trades SET status = 'open' WHERE id = ?", id);
  return { success: true, trade };
}

async function rejectTrade(uid, id) {
  const trade = await db.get("SELECT * FROM trades WHERE id = ? AND user_id = ? AND status = 'pending_approval'", id, uid);
  if (!trade) return { success: false, message: `No pending trade found with id ${id}` };
  // Set closed_at so the cleanup job knows when the 24h retention clock started
  await db.run("UPDATE trades SET status = 'rejected', closed_at = CURRENT_TIMESTAMP WHERE id = ?", id);
  return { success: true, trade };
}

function findLatest(uid, symbolOrName, mode) {
  return db.get(`
    SELECT * FROM trades
    WHERE status = 'pending_approval' AND user_id = ? AND mode = ? AND (symbol LIKE ? OR name LIKE ?)
    ORDER BY id DESC LIMIT 1
  `, uid, (mode || 'pulse').toLowerCase(), `%${symbolOrName}%`, `%${symbolOrName}%`);
}

async function approveLatest(uid, symbolOrName, mode) {
  const trade = await findLatest(uid, symbolOrName, mode);
  if (!trade) return { success: false, message: `No pending trade found matching "${symbolOrName}"` };
  return approveTrade(uid, trade.id);
}

async function rejectLatest(uid, symbolOrName, mode) {
  const trade = await findLatest(uid, symbolOrName, mode);
  if (!trade) return { success: false, message: `No pending trade found matching "${symbolOrName}"` };
  return rejectTrade(uid, trade.id);
}

module.exports = { listPending, approveTrade, rejectTrade, approveLatest, rejectLatest };
