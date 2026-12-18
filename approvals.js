// Approving or rejecting a setup. Every call is limited to the user's own trades.
const db = require('./db');

function listPending(uid, mode) {
  const m = mode ? mode.toLowerCase() : null;
  return m
    ? db.prepare("SELECT * FROM trades WHERE status = 'pending_approval' AND user_id = ? AND mode = ? ORDER BY id DESC").all(uid, m)
    : db.prepare("SELECT * FROM trades WHERE status = 'pending_approval' AND user_id = ? ORDER BY id DESC").all(uid);
}

function approveTrade(uid, id) {
  const trade = db.prepare("SELECT * FROM trades WHERE id = ? AND user_id = ? AND status = 'pending_approval'").get(id, uid);
  if (!trade) return { success: false, message: `No pending trade found with id ${id}` };
  db.prepare("UPDATE trades SET status = 'open' WHERE id = ?").run(id);
  return { success: true, trade };
}

function rejectTrade(uid, id) {
  const trade = db.prepare("SELECT * FROM trades WHERE id = ? AND user_id = ? AND status = 'pending_approval'").get(id, uid);
  if (!trade) return { success: false, message: `No pending trade found with id ${id}` };
  // Set closed_at so the cleanup job knows when the 24h retention clock started
  db.prepare("UPDATE trades SET status = 'rejected', closed_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
  return { success: true, trade };
}

function findLatest(uid, symbolOrName, mode) {
  const m = (mode || 'pulse').toLowerCase();
  return db.prepare(`
    SELECT * FROM trades
    WHERE status = 'pending_approval' AND user_id = ? AND mode = ? AND (symbol LIKE ? OR name LIKE ?)
    ORDER BY id DESC LIMIT 1
  `).get(uid, m, `%${symbolOrName}%`, `%${symbolOrName}%`);
}

function approveLatest(uid, symbolOrName, mode) {
  const trade = findLatest(uid, symbolOrName, mode);
  if (!trade) return { success: false, message: `No pending trade found matching "${symbolOrName}"` };
  return approveTrade(uid, trade.id);
}

function rejectLatest(uid, symbolOrName, mode) {
  const trade = findLatest(uid, symbolOrName, mode);
  if (!trade) return { success: false, message: `No pending trade found matching "${symbolOrName}"` };
  return rejectTrade(uid, trade.id);
}

module.exports = { listPending, approveTrade, rejectTrade, approveLatest, rejectLatest };
