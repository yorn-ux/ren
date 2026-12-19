// The morning briefing: written to be read aloud, built from what Ren already has.
const db = require('./db');
const watchlist = require('./watchlist');
const reminders = require('./reminders');
const watches = require('./watches');
const { getMarketStatus } = require('./market_hours');
const { notifyUser } = require('./push');
const { listUsers } = require('./auth');

const MORNING_HOUR = 7; // Nairobi time

const nairobiNow = (now = new Date()) => new Date(now.getTime() + 3 * 3600000);
const today = now => nairobiNow(now).toISOString().slice(0, 10);
const join = items => items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0];
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function marketsLine() {
  const open = watchlist.filter(a => getMarketStatus(a.symbol).open).map(a => a.name);
  if (!open.length) return 'The markets are closed for now.';
  return `${join(open)} ${open.length > 1 ? 'are' : 'is'} open.`;
}

async function setupsLine(uid) {
  const rows = await db.all("SELECT name, direction, status FROM trades WHERE user_id = ? AND status IN ('pending_approval','open','approved')", uid);
  const pending = rows.filter(r => r.status === 'pending_approval');
  const live = rows.length - pending.length;
  const parts = [];
  if (pending.length) parts.push(`${count(pending.length, 'setup')} waiting for your decision: ${join(pending.slice(0, 3).map(r => `a ${r.direction.toLowerCase()} on ${r.name}`))}`);
  if (live) parts.push(`${count(live, 'trade')} being tracked`);
  return parts.length ? `You have ${parts.join(', and ')}.` : 'No setups need your attention.';
}

async function tasksLine(uid) {
  const list = await reminders.listReminders(uid);
  if (!list.length) return 'Your schedule is clear of deadlines.';
  const late = list.filter(r => r.overdue);
  const next = list.filter(r => !r.overdue).slice(0, 2);
  const parts = [];
  if (late.length) parts.push(`${count(late.length, 'item')} overdue, starting with ${late[0].title}.`);
  if (next.length) parts.push(`Coming up: ${join(next.map(r => `${r.title} on ${r.due}`))}.`);
  return parts.join(' ');
}

// The first finding from each topic searched today, without its link.
async function newsLines(uid, now) {
  return (await watches.listWatches(uid))
    .filter(w => w.result && w.last_day === today(now))
    .map(w => {
      const first = w.result.split('\n').map(l => l.replace(/https?:\/\/\S+/g, '').replace(/^[\s\-*•]+|[\s()[\]:–-]+$/g, '')).find(Boolean);
      return first ? `On ${w.topic}: ${first.slice(0, 220)}.`.replace(/\.\.$/, '.') : null;
    })
    .filter(Boolean);
}

async function buildBriefing(uid, name, now = new Date()) {
  const hour = nairobiNow(now).getUTCHours();
  const part = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  const date = now.toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'long', day: 'numeric', month: 'long' });

  return [
    `Good ${part}, ${name}. It is ${date}.`,
    `${marketsLine()} ${await setupsLine(uid)}`,
    await tasksLine(uid),
    ...(await newsLines(uid, now)),
    'Where would you like to begin?',
  ].join('\n\n');
}

let announcedDay = null; // set once everyone has been told today

// Once a day, for each user, after 7am Nairobi time.
async function announceMorning(now = new Date(), send = (uid, title, body) => notifyUser(uid, 'briefing', title, body, '/')) {
  if (nairobiNow(now).getUTCHours() < MORNING_HOUR) return;
  const day = today(now);
  if (announcedDay === day) return;
  for (const user of await listUsers()) {
    const key = `announced:${user.id}`;
    if ((await db.get('SELECT value FROM state WHERE key = ?', key))?.value === day) continue;
    await db.run('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, day);
    await send(user.id, `Good morning, ${user.name}`, 'Your briefing is ready.');
  }
  announcedDay = day;
}

function startMorning() {
  const tick = () => announceMorning().catch(err => console.log('Morning check failed:', err.message));
  tick();
  setInterval(tick, 5 * 60000);
}

module.exports = { buildBriefing, announceMorning, startMorning };
