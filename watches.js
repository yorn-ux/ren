// Topics Ren searches once a day (jobs, inventions, news), so Yorn does not miss them.
const db = require('./db');
const { webSearch } = require('./search');
const { notify } = require('./notify');

const MAX_WATCHES = 3; // each one costs a web search every day
const BRIEFING_HOUR = 7; // Nairobi time

const listWatches = uid => uid === undefined
  ? db.all('SELECT * FROM watches ORDER BY id')
  : db.all('SELECT * FROM watches WHERE user_id = ? ORDER BY id', uid);

async function addWatch(uid, topic) {
  const text = String(topic || '').trim().slice(0, 200);
  if (!text) return { saved: false, reason: 'No topic given' };
  if ((await listWatches(uid)).length >= MAX_WATCHES) return { saved: false, reason: `Limit of ${MAX_WATCHES} watches reached; remove one first` };
  await db.run('INSERT INTO watches (user_id, topic) VALUES (?, ?) ON CONFLICT DO NOTHING', uid, text);
  return { saved: true, topic: text };
}

async function removeWatch(uid, id) {
  return { removed: (await db.run('DELETE FROM watches WHERE id = ? AND user_id = ?', Number(id), uid)).changes > 0 };
}

let running = false;

async function runBriefing(now = new Date()) {
  const local = new Date(now.getTime() + 3 * 3600000); // Nairobi is UTC+3
  const today = local.toISOString().slice(0, 10);
  if (running || local.getUTCHours() < BRIEFING_HOUR) return;
  running = true;

  try {
    let fresh = 0;
    for (const watch of (await listWatches()).filter(w => w.last_day !== today)) {
      try {
        const result = await webSearch(`Latest from the past few days: ${watch.topic}`);
        await db.run('UPDATE watches SET last_day = ?, result = ? WHERE id = ?', today, result, watch.id);
        fresh++;
      } catch (err) {
        console.log(`Watch "${watch.topic}" failed: ${err.message}`);
      }
      // Stay within the free tier's per-minute limit.
      await new Promise(resolve => setTimeout(resolve, 60000));
    }
    if (fresh) notify('Ren: briefing ready', `${fresh} topic(s) updated. Open the News tab.`);
  } finally {
    running = false;
  }
}

function startBriefings() {
  const tick = () => runBriefing().catch(err => console.log('Briefing failed:', err.message));
  tick();
  setInterval(tick, 30 * 60000);
}

module.exports = { addWatch, removeWatch, listWatches, runBriefing, startBriefings };
