// Admin-only user management. Every route that uses this sits behind auth.requireAdmin.
const db = require('./db');
const auth = require('./auth');
const billing = require('./billing');

async function overview() {
  const users = await auth.listUsers();
  const out = [];
  for (const u of users) {
    const count = async (sql, ...a) => Number((await db.get(sql, ...a))?.n || 0);
    const status = await billing.status(u);
    out.push({
      id: u.id, username: u.username, name: u.name, role: u.role, createdAt: u.created_at,
      plan: status.label, periodEnd: status.periodEnd, usedToday: status.usedToday, dailyLimit: status.dailyLimit,
      lastActive: (await db.get("SELECT MAX(created_at) AS t FROM messages WHERE user_id = ? AND role = 'user'", u.id))?.t || null,
      messages: await count("SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND role = 'user'", u.id),
      memories: await count('SELECT COUNT(*) AS n FROM facts WHERE user_id = ?', u.id),
      trades: await count('SELECT COUNT(*) AS n FROM trades WHERE user_id = ?', u.id),
      openTrades: await count("SELECT COUNT(*) AS n FROM trades WHERE user_id = ? AND status IN ('pending_approval','approved','open')", u.id),
      devices: await count('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', u.id),
      signedIn: await count('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > ?', u.id, new Date().toISOString()),
    });
  }
  return { max: auth.MAX_USERS, users: out };
}

// Gives Pro for a number of days (added to any time left) after the admin has seen the payment.
async function grantPro(userId, days) {
  const n = Math.floor(Number(days));
  if (!(n >= 1 && n <= 365)) return { ok: false, error: 'Days must be between 1 and 365' };
  const target = await db.get('SELECT id, role FROM users WHERE id = ?', userId);
  if (!target) return { ok: false, error: 'No such user' };
  if (target.role === 'admin') return { ok: false, error: 'The admin already has no limits' };
  const sub = await db.get('SELECT period_end FROM subscriptions WHERE user_id = ?', userId);
  const start = sub && new Date(sub.period_end) > new Date() ? new Date(sub.period_end) : new Date();
  const end = new Date(start.getTime() + n * 86400000).toISOString();
  await db.run('INSERT INTO subscriptions (user_id, plan, period_end) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET plan = excluded.plan, period_end = excluded.period_end', userId, 'pro', end);
  return { ok: true, periodEnd: end };
}

async function revokePro(userId) {
  await db.run('DELETE FROM subscriptions WHERE user_id = ?', userId);
  return { ok: true };
}

async function signOutEverywhere(userId) {
  await db.run('DELETE FROM sessions WHERE user_id = ?', userId);
  return { ok: true };
}

module.exports = { overview, grantPro, revokePro, signOutEverywhere };
