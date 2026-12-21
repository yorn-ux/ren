// The economic calendar: high-impact USD and EUR events, which move Gold and EURUSD.
// The feed is a public weekly JSON list. It is fetched at most once an hour, kept in memory,
// and if the feed fails the last good copy is used. Nothing here needs a key.
const FEED = process.env.CALENDAR_URL || 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const CURRENCIES = new Set(['USD', 'EUR']);
const TTL_MS = 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;

let events = [], fetchedAt = 0, failedAt = 0, lastError = '', inflight = null;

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
  try {
    const res = await fetch(FEED, { headers: { 'User-Agent': 'Mozilla/5.0 Ren' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`The calendar feed answered ${res.status}`);
    events = parse(await res.json());
    fetchedAt = Date.now(); failedAt = 0; lastError = '';
  } catch (err) {
    failedAt = Date.now(); lastError = err.message;
    console.log(`Calendar: ${err.message}`);
  }
}

// Fresh enough? Use memory. Otherwise fetch, but never hammer a feed that just failed.
async function load() {
  const now = Date.now();
  if (now - fetchedAt < TTL_MS) return;
  if (failedAt && now - failedAt < RETRY_MS) return;
  inflight = inflight || refresh().finally(() => { inflight = null; });
  await inflight;
}

async function getCalendar(nowMs = Date.now()) {
  await load();
  const upcoming = events.find(e => e.impact === 'high' && e.ts >= nowMs - 60000) || null;
  return { available: fetchedAt > 0, error: fetchedAt ? '' : lastError, updatedAt: fetchedAt || null, events, next: upcoming };
}

// High-impact events starting within the next 30 minutes.
async function dueSoon(nowMs = Date.now()) {
  await load();
  return events.filter(e => e.impact === 'high' && e.ts > nowMs && e.ts - nowMs <= 30 * 60000);
}

module.exports = { getCalendar, dueSoon, parse, dayKey };
