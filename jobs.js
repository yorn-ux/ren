// Timed notifications: a warning before high-impact news, the Friday close reminder and the evening summary.
// Each job checks the clock first and only touches the database when something is actually due,
// so a sleeping database is not woken for nothing. Sent-markers live in the state table so a restart
// does not repeat them.
const db = require('./db');
const calendar = require('./calendar');
const { notifyUser } = require('./push');
const { listUsers } = require('./auth');
const { buildDailyReport } = require('./report');

const alerted = new Set();

const nairobi = (now = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(now).map(x => [x.type, x.value]));
  return { weekday: p.weekday, hour: Number(p.hour) % 24 };
};
const today = (now = new Date()) => calendar.dayKey(now.getTime());
const clock = ms => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit' });

async function marked(key, day) {
  return (await db.get('SELECT value FROM state WHERE key = ?', key))?.value === day;
}
const mark = (key, day) => db.run('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, day);

async function newsAlerts(now = new Date()) {
  const due = (await calendar.dueSoon(now.getTime())).filter(e => !alerted.has(e.id));
  if (!due.length) return 0;
  due.forEach(e => alerted.add(e.id));
  const users = await listUsers();
  let sent = 0;
  for (const e of due) {
    const mins = Math.max(1, Math.round((e.ts - now.getTime()) / 60000));
    for (const u of users) {
      const r = await notifyUser(u.id, 'news', 'High-impact news soon', `${e.currency} ${e.title} at ${clock(e.ts)} (in ${mins} min). No pending orders now; close or reduce open trades.`, '/#news');
      sent += r.sent || 0;
    }
  }
  return sent;
}

// Friday 23:00 to 23:59 Nairobi: forex closes at midnight.
async function weekendReminder(now = new Date()) {
  const { weekday, hour } = nairobi(now);
  if (weekday !== 'Fri' || hour !== 23) return 0;
  const day = today(now);
  if (await marked('weekend_reminder_day', day)) return 0;
  await mark('weekend_reminder_day', day);
  let sent = 0;
  for (const u of await listUsers()) {
    const n = (await db.get("SELECT COUNT(*) AS n FROM trades WHERE user_id = ? AND status IN ('open', 'approved', 'pending_approval')", u.id)).n;
    if (!n) continue;
    const r = await notifyUser(u.id, 'weekend', 'Markets close within the hour', `You have ${n} trade${n === 1 ? '' : 's'} open or waiting. Decide now whether to hold ${n === 1 ? 'it' : 'them'} over the weekend.`, '/#trades');
    sent += r.sent || 0;
  }
  return sent;
}

// 20:00 to 20:59 Nairobi, only for users who turned the summary on.
async function dailySummary(now = new Date()) {
  if (nairobi(now).hour !== 20) return 0;
  const day = today(now);
  if (await marked('daily_summary_day', day)) return 0;
  await mark('daily_summary_day', day);
  const utc = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const startUtc = utc(Date.parse(`${day}T00:00:00+03:00`)), endUtc = utc(Date.parse(`${day}T00:00:00+03:00`) + 86400000);
  let sent = 0;
  const wanting = await db.all("SELECT user_id FROM user_settings WHERE key = 'notify_summary' AND value = 'on'");
  const { next } = await calendar.getCalendar(now.getTime());
  for (const { user_id: uid } of wanting) {
    const closed = await db.all("SELECT status, entry, stop_loss, take_profit, result_r FROM trades WHERE user_id = ? AND status IN ('hit_tp', 'hit_sl') AND closed_at >= ? AND closed_at < ?", uid, startUtc, endUtc);
    const waiting = (await db.get("SELECT COUNT(*) AS n FROM trades WHERE user_id = ? AND status = 'pending_approval'", uid)).n;
    const net = closed.reduce((a, t) => a + (t.result_r != null ? Number(t.result_r) : t.status === 'hit_sl' ? -1 : Math.abs(t.take_profit - t.entry) / (Math.abs(t.entry - t.stop_loss) || 1)), 0);
    const parts = [closed.length ? `${closed.length} closed today, net ${net >= 0 ? '+' : ''}${net.toFixed(1)}R.` : 'No trades closed today.'];
    if (waiting) parts.push(`${waiting} waiting for your approval.`);
    if (next) parts.push(`Next high-impact: ${next.currency} ${next.title}, ${clock(next.ts)}.`);
    const r = await notifyUser(uid, 'summary', 'Your evening summary', parts.join(' '), '/#journal');
    sent += r.sent || 0;
  }
  return sent;
}

// From 23:00 Nairobi, after New York: the day's report is saved and announced once.
async function dailyReport(now = new Date()) {
  if (nairobi(now).hour !== 23 || ['Sat', 'Sun'].includes(nairobi(now).weekday)) return 0;
  const day = today(now);
  if (await marked('daily_report_day', day)) return 0;
  await mark('daily_report_day', day);
  let sent = 0;
  for (const u of await listUsers()) {
    await mark(`report:${u.id}`, await buildDailyReport(u.id, now.getTime()));
    const r = await notifyUser(u.id, 'summary', 'Ren daily market report', 'Your report for today is ready. Ask me for the daily report in chat.', '/#chat');
    sent += r.sent || 0;
  }
  return sent;
}

async function runJobs(now = new Date()) {
  for (const [name, fn] of [['daily report', dailyReport], ['news alerts', newsAlerts], ['weekend reminder', weekendReminder], ['daily summary', dailySummary]]) {
    try { await fn(now); } catch (err) { console.log(`Jobs: ${name} failed: ${err.message}`); }
  }
}

// Used when no outside timer calls /tick.
function startJobs() { setInterval(() => runJobs(), 5 * 60 * 1000); }

module.exports = { runJobs, startJobs, newsAlerts, weekendReminder, dailySummary, dailyReport };
