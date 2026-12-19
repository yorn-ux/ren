// Simple billing. Ren never handles money: a user pays the admin outside Ren (for
// example by M-Pesa), enters the transaction code, and the admin confirms it
// against their own statement. Confirming extends the Pro plan by 30 days.
const db = require('./db');

const PLANS = {
  free: { label: 'Free', price: 0, dailyMessages: Number(process.env.FREE_DAILY_MESSAGES) || 20 },
  pro: { label: 'Pro', price: Number(process.env.PRO_PRICE_KES) || 500, dailyMessages: null, days: 30 },
};

const today = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10); // Nairobi day

async function planFor(user) {
  if (user.role === 'admin') return { plan: 'pro', periodEnd: null };
  const sub = await db.get('SELECT * FROM subscriptions WHERE user_id = ?', user.id);
  if (sub && sub.period_end > new Date().toISOString()) return { plan: sub.plan, periodEnd: sub.period_end };
  return { plan: 'free', periodEnd: null };
}

async function status(user) {
  const { plan, periodEnd } = await planFor(user);
  const used = (await db.get('SELECT count FROM usage WHERE user_id = ? AND day = ?', user.id, today()))?.count || 0;
  const pending = (await db.get("SELECT id, reference, amount, created_at FROM invoices WHERE user_id = ? AND status = 'pending'", user.id)) || null;
  return {
    plan, label: PLANS[plan].label, periodEnd, admin: user.role === 'admin',
    dailyLimit: PLANS[plan].dailyMessages, usedToday: used,
    proPrice: PLANS.pro.price, proDays: PLANS.pro.days,
    pay: process.env.PAY_INSTRUCTIONS || 'Ask the Ren admin for payment details.',
    pending,
  };
}

// Counts one chat message. Free users have a daily allowance; Pro and admin do not.
async function useMessage(user) {
  const { plan } = await planFor(user);
  const limit = PLANS[plan].dailyMessages;
  const used = (await db.get('SELECT count FROM usage WHERE user_id = ? AND day = ?', user.id, today()))?.count || 0;
  if (limit !== null && used >= limit) return { ok: false, limit };
  await db.run('INSERT INTO usage (user_id, day, count) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET count = usage.count + 1', user.id, today());
  return { ok: true };
}

async function requestUpgrade(user, reference) {
  const ref = String(reference || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{8,12}$/.test(ref)) return { ok: false, error: 'Enter the payment code from your M-Pesa message (8 to 12 letters and digits)' };
  if (await db.get("SELECT 1 FROM invoices WHERE user_id = ? AND status = 'pending'", user.id)) return { ok: false, error: 'You already have a payment waiting for confirmation' };
  try {
    await db.run('INSERT INTO invoices (user_id, plan, amount, reference, created_at) VALUES (?, ?, ?, ?, ?)',
      user.id, 'pro', PLANS.pro.price, ref, new Date().toISOString());
  } catch (err) {
    return { ok: false, error: 'That payment code has already been used' };
  }
  return { ok: true };
}

const listInvoices = userId =>
  db.all('SELECT id, plan, amount, reference, status, created_at, decided_at FROM invoices WHERE user_id = ? ORDER BY id DESC LIMIT 50', userId);

const listAllInvoices = () =>
  db.all("SELECT i.*, u.username, u.name FROM invoices i JOIN users u ON u.id = i.user_id ORDER BY (CASE WHEN i.status = 'pending' THEN 0 ELSE 1 END), i.id DESC LIMIT 100");

async function confirmInvoice(id) {
  const inv = await db.get("SELECT * FROM invoices WHERE id = ? AND status = 'pending'", id);
  if (!inv) return { ok: false, error: 'No pending invoice with that id' };
  const now = new Date();
  const sub = await db.get('SELECT period_end FROM subscriptions WHERE user_id = ?', inv.user_id);
  const start = sub && new Date(sub.period_end) > now ? new Date(sub.period_end) : now;
  const end = new Date(start.getTime() + PLANS.pro.days * 86400000).toISOString();
  await db.transaction(async tx => {
    await tx.run("UPDATE invoices SET status = 'paid', decided_at = ? WHERE id = ?", now.toISOString(), id);
    await tx.run('INSERT INTO subscriptions (user_id, plan, period_end) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET plan = excluded.plan, period_end = excluded.period_end',
      inv.user_id, inv.plan, end);
  });
  return { ok: true, periodEnd: end };
}

async function rejectInvoice(id) {
  const r = await db.run("UPDATE invoices SET status = 'rejected', decided_at = ? WHERE id = ? AND status = 'pending'", new Date().toISOString(), id);
  return r.changes ? { ok: true } : { ok: false, error: 'No pending invoice with that id' };
}

module.exports = { PLANS, status, useMessage, requestUpgrade, listInvoices, listAllInvoices, confirmInvoice, rejectInvoice };
