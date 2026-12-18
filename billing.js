// Simple billing. Ren never handles money: a user pays the admin outside Ren (for
// example by M-Pesa), enters the transaction code, and the admin confirms it
// against their own statement. Confirming extends the Pro plan by 30 days.
const db = require('./db');

const PLANS = {
  free: { label: 'Free', price: 0, dailyMessages: Number(process.env.FREE_DAILY_MESSAGES) || 20 },
  pro: { label: 'Pro', price: Number(process.env.PRO_PRICE_KES) || 500, dailyMessages: null, days: 30 },
};

db.exec(`
  CREATE TABLE IF NOT EXISTS subscriptions (
    user_id INTEGER PRIMARY KEY,
    plan TEXT NOT NULL,
    period_end TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    plan TEXT NOT NULL,
    amount INTEGER NOT NULL,
    reference TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS invoice_reference ON invoices (reference) WHERE status IN ('pending', 'paid');
  CREATE TABLE IF NOT EXISTS usage (
    user_id INTEGER NOT NULL,
    day TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
  );
`);

const today = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10); // Nairobi day

function planFor(user) {
  if (user.role === 'admin') return { plan: 'pro', periodEnd: null };
  const sub = db.prepare('SELECT * FROM subscriptions WHERE user_id = ?').get(user.id);
  if (sub && sub.period_end > new Date().toISOString()) return { plan: sub.plan, periodEnd: sub.period_end };
  return { plan: 'free', periodEnd: null };
}

function status(user) {
  const { plan, periodEnd } = planFor(user);
  const used = db.prepare('SELECT count FROM usage WHERE user_id = ? AND day = ?').get(user.id, today())?.count || 0;
  const pending = db.prepare("SELECT id, reference, amount, created_at FROM invoices WHERE user_id = ? AND status = 'pending'").get(user.id) || null;
  return {
    plan, label: PLANS[plan].label, periodEnd, admin: user.role === 'admin',
    dailyLimit: PLANS[plan].dailyMessages, usedToday: used,
    proPrice: PLANS.pro.price, proDays: PLANS.pro.days,
    pay: process.env.PAY_INSTRUCTIONS || 'Ask the Ren admin for payment details.',
    pending,
  };
}

// Counts one chat message. Free users have a daily allowance; Pro and admin do not.
function useMessage(user) {
  const { plan } = planFor(user);
  const limit = PLANS[plan].dailyMessages;
  const used = db.prepare('SELECT count FROM usage WHERE user_id = ? AND day = ?').get(user.id, today())?.count || 0;
  if (limit !== null && used >= limit) return { ok: false, limit };
  db.prepare('INSERT INTO usage (user_id, day, count) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET count = count + 1').run(user.id, today());
  return { ok: true };
}

function requestUpgrade(user, reference) {
  const ref = String(reference || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{8,12}$/.test(ref)) return { ok: false, error: 'Enter the payment code from your M-Pesa message (8 to 12 letters and digits)' };
  if (db.prepare("SELECT 1 FROM invoices WHERE user_id = ? AND status = 'pending'").get(user.id)) return { ok: false, error: 'You already have a payment waiting for confirmation' };
  try {
    db.prepare('INSERT INTO invoices (user_id, plan, amount, reference, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(user.id, 'pro', PLANS.pro.price, ref, new Date().toISOString());
  } catch (err) {
    return { ok: false, error: 'That payment code has already been used' };
  }
  return { ok: true };
}

const listInvoices = userId =>
  db.prepare('SELECT id, plan, amount, reference, status, created_at, decided_at FROM invoices WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(userId);

const listAllInvoices = () =>
  db.prepare('SELECT i.*, u.username, u.name FROM invoices i JOIN users u ON u.id = i.user_id ORDER BY (i.status = \'pending\') DESC, i.id DESC LIMIT 100').all();

function confirmInvoice(id) {
  const inv = db.prepare("SELECT * FROM invoices WHERE id = ? AND status = 'pending'").get(id);
  if (!inv) return { ok: false, error: 'No pending invoice with that id' };
  const now = new Date();
  const sub = db.prepare('SELECT period_end FROM subscriptions WHERE user_id = ?').get(inv.user_id);
  const start = sub && new Date(sub.period_end) > now ? new Date(sub.period_end) : now;
  const end = new Date(start.getTime() + PLANS.pro.days * 86400000).toISOString();
  db.transaction(() => {
    db.prepare("UPDATE invoices SET status = 'paid', decided_at = ? WHERE id = ?").run(now.toISOString(), id);
    db.prepare('INSERT INTO subscriptions (user_id, plan, period_end) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET plan = excluded.plan, period_end = excluded.period_end')
      .run(inv.user_id, inv.plan, end);
  })();
  return { ok: true, periodEnd: end };
}

function rejectInvoice(id) {
  const r = db.prepare("UPDATE invoices SET status = 'rejected', decided_at = ? WHERE id = ? AND status = 'pending'").run(new Date().toISOString(), id);
  return r.changes ? { ok: true } : { ok: false, error: 'No pending invoice with that id' };
}

module.exports = { PLANS, status, useMessage, requestUpgrade, listInvoices, listAllInvoices, confirmInvoice, rejectInvoice };
