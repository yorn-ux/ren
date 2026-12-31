// Approving or rejecting a setup. Every call is limited to the user's own trades.
const db = require('./db');
const calendar = require('./calendar');
const { CONFIG } = require('./smcConfig');
const { RULES, state, stopReason, symbolReason } = require('./guards');

function listPending(uid, mode) {
  return mode
    ? db.all("SELECT * FROM trades WHERE status = 'pending_approval' AND user_id = ? AND mode = ? ORDER BY id DESC", uid, mode.toLowerCase())
    : db.all("SELECT * FROM trades WHERE status = 'pending_approval' AND user_id = ? ORDER BY id DESC", uid);
}

// The news blackout applies at approval too. Unknown calendar means no approval, as for new setups.
async function newsReason() {
  if (process.env.REN_CALENDAR_FAIL_CLOSED !== 'false' && !(await calendar.getCalendar()).available) return 'I cannot check the news calendar right now, so I will not approve a new trade.';
  const { blocking } = await calendar.newsWindow(CONFIG.news);
  return blocking ? `${blocking.title || 'A high-impact event'} is too close. No new trades until price has settled.` : null;
}

async function approveTrade(uid, id) {
  const wanted = await db.get("SELECT symbol, created_at, context FROM trades WHERE id = ? AND user_id = ? AND status = 'pending_approval'", id, uid);
  if (wanted && CONFIG.suspended.includes(wanted.symbol) && !String(wanted.context || '').includes('"strategy":"donchian')) return { success: false, message: `${wanted.symbol} is suspended while its rules are being researched.` };
  if (wanted && String(wanted.context || '').includes('"strategy":"playbook-v5"') && Date.now() - Date.parse(`${String(wanted.created_at).replace(' ', 'T').replace(/Z$/, '')}Z`) > 2 * 3600000) {
    return { success: false, message: 'This setup is more than 2 hours old. The order it describes has expired.' };
  }
  if (wanted && String(wanted.context || '').includes('"strategy":"donchian') && Date.now() - Date.parse(`${String(wanted.created_at).replace(' ', 'T').replace(/Z$/, '')}Z`) > 3600000) {
    return { success: false, message: 'This breakout signal is more than an hour old. The entry it describes has passed.' };
  }
  const news = await newsReason();
  if (news) return { success: false, message: news };
  return db.transaction(async tx => {
    if (db.isPg) await tx.get('SELECT pg_advisory_xact_lock(72419032, ?)', uid);
    const trade = await tx.get("SELECT * FROM trades WHERE id = ? AND user_id = ? AND status = 'pending_approval'", id, uid);
    if (!trade) return { success: false, message: `No pending trade found with id ${id}` };

    // Daily limits and stop rules are checked again at the moment of approval.
    const today = await state(uid, Date.now(), tx);
    const limit = stopReason(today) || symbolReason(today, trade.symbol, trade.name);
    if (limit) return { success: false, message: limit };

    const active = await tx.all(
      "SELECT symbol, direction FROM trades WHERE user_id = ? AND status IN ('pending_approval', 'approved', 'open') AND id != ?",
      uid, id
    );
    if (active.some(t => t.symbol === trade.symbol)) {
      return { success: false, message: 'A trade on this pair is already active. Reject or close it before approving this setup.' };
    }
    if (active.length >= RULES.maxOpenTrades) {
      return { success: false, message: `The maximum of ${RULES.maxOpenTrades} pending or active trades has been reached. Reject or close a setup before approving this one.` };
    }

    // Conditional transition prevents two requests from approving the same stale pending row.
    const changed = await tx.run(
      "UPDATE trades SET status = 'open', opened_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND status = 'pending_approval'",
      id, uid
    );
    if (!changed.changes) return { success: false, message: 'This setup is no longer pending approval.' };
    return { success: true, trade: { ...trade, status: 'open' } };
  });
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
