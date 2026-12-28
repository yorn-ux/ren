// The economic calendar: high-impact USD events, which move Gold and the Nasdaq.
// The feed is a public weekly JSON list. It is fetched at most once an hour. The last good copy is
// also saved in the database, so a restart or a refusing feed does not leave Ren with nothing.
// A saved copy from the same week counts as usable for 24 hours. Nothing here needs a key.
const FEEDS = [process.env.CALENDAR_URL, 'https://nfs.faireconomy.media/ff_calendar_thisweek.json', 'https://cdn-nfs.faireconomy.media/ff_calendar_thisweek.json'].filter(Boolean);
const CURRENCIES = new Set(['USD']);
const TTL_MS = 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const USABLE_MS = 24 * 60 * 60 * 1000;
const SAVE_KEY = 'calendar:last';

let events = [], fetchedAt = 0, failedAt = 0, lastError = '', inflight = null, restoring = null;

// The feed's weeks run Sunday to Saturday.
const weekOf = ms => Math.floor((ms / 86400000 + 4) / 7);
const usable = (at, now) => at > 0 && now - at <= USABLE_MS && weekOf(at) === weekOf(now);

// The database is only a safety net here: if it fails, the calendar still works from memory.
async function restore() {
  try {
    const db = require('./db');
    await db.ready;
    const saved = JSON.parse((await db.get('SELECT value FROM state WHERE key = ?', SAVE_KEY))?.value || 'null');
    if (saved && saved.at > fetchedAt && Array.isArray(saved.events)) { events = saved.events; fetchedAt = saved.at; }
  } catch (err) { console.log(`Calendar: could not read the saved copy: ${err.message}`); }
}

async function save() {
  try {
    const db = require('./db');
    await db.ready;
    await db.run('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', SAVE_KEY, JSON.stringify({ at: fetchedAt, events }));
  } catch (err) { console.log(`Calendar: could not save a copy: ${err.message}`); }
}

const dayKey = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });

// Turns the feed's rows into plain events. Rows that do not parse are dropped.
function parse(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const ts = Date.parse(r?.date);
    const impact = String(r?.impact || '').toLowerCase();
    const currency = String(r?.country || r?.currency || '').toUpperCase();
    if (!Number.isFinite(ts) || !['high', 'medium', 'low'].includes(impact) || !CURRENCIES.has(currency) || !r.title) continue;
    out.push({
      id: `${ts}|${currency}|${r.title}`, ts, currency, impact, title: String(r.title).slice(0, 120),
      forecast: String(r.forecast || '').slice(0, 20), previous: String(r.previous || '').slice(0, 20),
    });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

async function refresh() {
  const errors = [];
  for (const url of FEEDS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Ren)', Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
        if (!res.ok) throw new Error(`answered ${res.status}`);
        const rows = await res.json();
        // A holiday week can have no USD events at all. That is a working calendar, not a broken one.
        if (!Array.isArray(rows) || !rows.length) throw new Error('returned no events');
        const parsed = parse(rows);
        events = parsed; fetchedAt = Date.now(); failedAt = 0; lastError = '';
        await save();
        return;
      } catch (err) {
        errors.push(`${new URL(url).hostname} ${err.message}`);
        if (/answered 4\d\d/.test(err.message)) break; // a refusal will not change on a second try
        await new Promise(r => setTimeout(r, 1500));
      }
    }
  }
  failedAt = Date.now(); lastError = errors.slice(-2).join('; ');
  console.log(`Calendar: ${lastError}`);
}

// Fresh enough? Use memory. Otherwise fetch, but never hammer a feed that just failed.
async function load() {
  await (restoring = restoring || restore());
  const now = Date.now();
  if (now - fetchedAt < TTL_MS) return;
  if (failedAt && now - failedAt < RETRY_MS) return;
  inflight = inflight || refresh().finally(() => { inflight = null; });
  await inflight;
}

async function getCalendar(nowMs = Date.now()) {
  await load();
  const upcoming = events.find(e => e.impact === 'high' && e.ts >= nowMs - 60000) || null;
  const stale = fetchedAt > 0 && nowMs - fetchedAt > TTL_MS;
  return { available: usable(fetchedAt, nowMs), stale, error: lastError, updatedAt: fetchedAt || null, events, next: upcoming };
}

// High-impact events starting within the next 30 minutes.
async function dueSoon(nowMs = Date.now()) {
  await load();
  return events.filter(e => e.impact === 'high' && e.ts > nowMs && e.ts - nowMs <= 30 * 60000);
}

// Playbook news window: no new setups shortly before or after a high-impact release, longer for the Fed.
const MAJOR = /FOMC|Federal Funds Rate/i;
async function newsWindow(cfg, nowMs = Date.now()) {
  await load();
  const high = events.filter(e => e.impact === 'high');
  const blocking = high.find(e => {
    const major = MAJOR.test(e.title), mins = (e.ts - nowMs) / 60000;
    return mins >= 0 ? mins <= (major ? cfg.majorBefore : cfg.before) : -mins <= (major ? cfg.majorAfter : cfg.after);
  }) || null;
  const next = high.find(e => e.ts > nowMs);
  return { blocking, minutesToNext: next ? Math.round((next.ts - nowMs) / 60000) : null };
}

module.exports = { getCalendar, dueSoon, newsWindow, parse, dayKey };
