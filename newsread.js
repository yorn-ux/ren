// "Ren's read" and the headlines on the News page. Both are written by the AI from the day's
// calendar and a web search, shared by every user and kept for three hours so the free AI quota is not burned.
const { callGroq } = require('./groq');
const { webSearch } = require('./search');
const calendar = require('./calendar');

const TTL_MS = 3 * 60 * 60 * 1000;
const RETRY_MS = 15 * 60 * 1000;
let cache = { at: 0, read: '', headlines: [] }, failedAt = 0, inflight = null;

const clock = ms => new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', hour: '2-digit', minute: '2-digit' });

async function writeRead(events) {
  const soon = events.filter(e => e.impact !== 'low' && e.ts > Date.now() - 3600000).slice(0, 12);
  if (!soon.length) return '';
  const list = soon.map(e => `${clock(e.ts)} ${e.currency} ${e.title} (${e.impact}) forecast ${e.forecast || '-'} previous ${e.previous || '-'}`).join('\n');
  const reply = await callGroq([
    { role: 'system', content: 'You are Ren, a calm, formal trading assistant. Using only the events listed, write at most 45 words on what matters for Gold and the Nasdaq around them. Name practical cautions such as wide spreads and fake sweeps. Do not predict a direction as fact and do not invent figures. Plain text, no lists.' },
    { role: 'user', content: `Upcoming events (Nairobi time):\n${list}` },
  ], { reasoningEffort: 'low', maxTokens: 400 });
  return String(reply.content || '').replace(/\s+/g, ' ').trim().slice(0, 400);
}

async function findHeadlines() {
  const reply = await callGroq([
    { role: 'system', content: 'Search the web. Find 3 current headlines from reputable sites, published in the last 24 hours, about gold, the US dollar or the Nasdaq. Reply with ONLY a JSON array like [{"title":"...","url":"https://..."}]. Never invent a headline or link. If you find none, reply [].' },
    { role: 'user', content: 'Latest gold and Nasdaq market headlines.' },
  ], { model: 'openai/gpt-oss-20b', tools: [{ type: 'browser_search' }], toolChoice: 'required', reasoningEffort: 'low', maxTokens: 1500, fallback: false });
  const m = String(reply.content || '').match(/\[[\s\S]*\]/);
  if (!m) return [];
  let rows; try { rows = JSON.parse(m[0]); } catch (e) { return []; }
  return rows.filter(r => r && typeof r.title === 'string' && /^https:\/\//.test(String(r.url))).slice(0, 3)
    .map(r => ({ title: r.title.replace(/【[^】]*】/g, '').slice(0, 140), url: String(r.url).slice(0, 300) }));
}

async function refresh() {
  try {
    const { events } = await calendar.getCalendar();
    const [read, headlines] = await Promise.all([writeRead(events).catch(e => { console.log(`News read: ${e.message}`); return ''; }), findHeadlines().catch(e => { console.log(`News headlines: ${e.message}`); return []; })]);
    cache = { at: headlines.length || read ? Date.now() : 0, read: read || cache.read, headlines: headlines.length ? headlines : cache.headlines };
    // Nothing came back: keep what we had and try again in 15 minutes instead of waiting three hours.
    failedAt = headlines.length || read ? 0 : Date.now();
  } catch (err) {
    failedAt = Date.now();
    console.log(`News read: ${err.message}`);
    // The calendar is down but headlines do not need it.
    try { const h = await findHeadlines(); if (h.length) cache = { ...cache, at: Date.now(), headlines: h }; } catch (e) { console.log(`News headlines: ${e.message}`); }
  }
}

async function get() {
  const now = Date.now();
  if (now - cache.at >= TTL_MS && !(failedAt && now - failedAt < RETRY_MS)) {
    inflight = inflight || refresh().finally(() => { inflight = null; });
    await inflight;
  }
  return { read: cache.read, headlines: cache.headlines, updatedAt: cache.at || null };
}

module.exports = { get };
