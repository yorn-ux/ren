// Deadlines and reminders. Times are entered in Nairobi time and stored in UTC.
const db = require('./db');
const { notifyUser } = require('./push');

const nairobi = iso => new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' });

// due is "YYYY-MM-DD HH:mm" in Nairobi time.
async function addReminder(uid, title, due, hoursBefore = 0, now = new Date()) {
  const text = String(title || '').trim().slice(0, 200);
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(String(due || '').trim());
  const when = match ? new Date(`${match[1]}T${match[2]}:00+03:00`) : null;

  if (!text || !when || isNaN(when)) return { saved: false, reason: 'Need a title and a time as YYYY-MM-DD HH:mm' };
  if (when <= now) return { saved: false, reason: 'That time has already passed' };

  const hours = Number(hoursBefore) || 0;
  const early = hours > 0 ? new Date(when - hours * 3600000) : null;
  const earlyAt = early && early > now ? early.toISOString() : null;

  const id = await db.insert('INSERT INTO reminders (user_id, title, due_at, early_at) VALUES (?, ?, ?, ?)', uid, text, when.toISOString(), earlyAt);

  await refreshNext();
  return { saved: true, id, title: text, due: nairobi(when), earlyNotice: earlyAt ? nairobi(earlyAt) : null };
}

async function listReminders(uid) {
  return (await db.all('SELECT * FROM reminders WHERE done = 0 AND user_id = ? ORDER BY due_at', uid))
    .map(r => ({ id: r.id, title: r.title, due: nairobi(r.due_at), overdue: new Date(r.due_at) <= new Date() }));
}

async function completeReminder(uid, id) {
  const completed = (await db.run('UPDATE reminders SET done = 1 WHERE id = ? AND user_id = ?', Number(id), uid)).changes > 0;
  if (completed) await refreshNext();
  return { completed };
}

// Anything that fell due while Ren was off is announced on the next check.
// When the next notice is due, kept in memory: most minutes nothing is due, and then no query is needed.
// null means unknown, so the database is checked.
let nextDueMs = null;
async function refreshNext() {
  let next = Infinity;
  for (const r of await db.all('SELECT due_at, early_at, early_sent FROM reminders WHERE done = 0 AND due_sent = 0')) {
    next = Math.min(next, Date.parse(r.due_at));
    if (r.early_at && !r.early_sent) next = Math.min(next, Date.parse(r.early_at));
  }
  nextDueMs = next;
}

async function checkReminders(now = new Date(), send = (uid, title, body) => notifyUser(uid, 'reminders', title, body, '/')) {
  if (nextDueMs !== null && now.getTime() < nextDueMs) return;
  const time = now.toISOString();

  for (const r of await db.all('SELECT * FROM reminders WHERE done = 0 AND due_sent = 0')) {
    if (r.due_at <= time) {
      await send(r.user_id, 'Due now', `${r.title} (${nairobi(r.due_at)})`);
      await db.run('UPDATE reminders SET due_sent = 1 WHERE id = ?', r.id);
    } else if (r.early_at && !r.early_sent && r.early_at <= time) {
      await send(r.user_id, 'Coming up', `${r.title}, due ${nairobi(r.due_at)}`);
      await db.run('UPDATE reminders SET early_sent = 1 WHERE id = ?', r.id);
    }
  }
  await refreshNext();
}

function startReminders() {
  const tick = () => checkReminders().catch(err => console.log('Reminder check failed:', err.message));
  tick();
  setInterval(tick, 60000);
}

module.exports = { addReminder, listReminders, completeReminder, checkReminders, startReminders };
