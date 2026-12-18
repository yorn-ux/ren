// Deadlines and reminders. Times are entered in Nairobi time and stored in UTC.
const db = require('./db');
const { notify } = require('./notify');

db.exec(`
  CREATE TABLE IF NOT EXISTS reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    due_at TEXT NOT NULL,
    early_at TEXT,
    early_sent INTEGER DEFAULT 0,
    due_sent INTEGER DEFAULT 0,
    done INTEGER DEFAULT 0
  );
`);
db.ensureColumn('reminders', 'user_id', 'INTEGER DEFAULT 1');

const nairobi = iso => new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' });

// due is "YYYY-MM-DD HH:mm" in Nairobi time.
function addReminder(uid, title, due, hoursBefore = 0, now = new Date()) {
  const text = String(title || '').trim().slice(0, 200);
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(String(due || '').trim());
  const when = match ? new Date(`${match[1]}T${match[2]}:00+03:00`) : null;

  if (!text || !when || isNaN(when)) return { saved: false, reason: 'Need a title and a time as YYYY-MM-DD HH:mm' };
  if (when <= now) return { saved: false, reason: 'That time has already passed' };

  const hours = Number(hoursBefore) || 0;
  const early = hours > 0 ? new Date(when - hours * 3600000) : null;
  const earlyAt = early && early > now ? early.toISOString() : null;

  const { lastInsertRowid } = db.prepare('INSERT INTO reminders (user_id, title, due_at, early_at) VALUES (?, ?, ?, ?)')
    .run(uid, text, when.toISOString(), earlyAt);

  return { saved: true, id: Number(lastInsertRowid), title: text, due: nairobi(when), earlyNotice: earlyAt ? nairobi(earlyAt) : null };
}

function listReminders(uid) {
  return db.prepare('SELECT * FROM reminders WHERE done = 0 AND user_id = ? ORDER BY due_at').all(uid)
    .map(r => ({ id: r.id, title: r.title, due: nairobi(r.due_at), overdue: new Date(r.due_at) <= new Date() }));
}

function completeReminder(uid, id) {
  return { completed: db.prepare('UPDATE reminders SET done = 1 WHERE id = ? AND user_id = ?').run(Number(id), uid).changes > 0 };
}

// Anything that fell due while Ren was off is announced on the next check.
function checkReminders(now = new Date(), send = notify) {
  const time = now.toISOString();

  for (const r of db.prepare('SELECT * FROM reminders WHERE done = 0 AND due_sent = 0').all()) {
    if (r.due_at <= time) {
      send('Ren: due now', `${r.title} (${nairobi(r.due_at)})`);
      db.prepare('UPDATE reminders SET due_sent = 1 WHERE id = ?').run(r.id);
    } else if (r.early_at && !r.early_sent && r.early_at <= time) {
      send('Ren: coming up', `${r.title}, due ${nairobi(r.due_at)}`);
      db.prepare('UPDATE reminders SET early_sent = 1 WHERE id = ?').run(r.id);
    }
  }
}

function startReminders() {
  checkReminders();
  setInterval(checkReminders, 60000);
}

module.exports = { addReminder, listReminders, completeReminder, checkReminders, startReminders };
