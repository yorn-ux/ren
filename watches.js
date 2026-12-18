// Topics Ren searches once a day (jobs, inventions, news), so Yorn does not miss them.
const db = require('./db');
const { webSearch } = require('./search');
const { notify } = require('./notify');

const MAX_WATCHES = 3; // each one costs a web search every day
const BRIEFING_HOUR = 7; // Nairobi time

db.exec(`
  CREATE TABLE IF NOT EXISTS watches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL DEFAULT 1,
    topic TEXT NOT NULL,
    last_day TEXT,
    result TEXT,
    UNIQUE (user_id, topic)
  );
`);

// An older watches table had topic UNIQUE on its own and no user_id: rebuild it.
if (!db.prepare('PRAGMA table_info(watches)').all().some(c => c.name === 'user_id')) {
  db.exec(`
    ALTER TABLE watches RENAME TO watches_old;
    CREATE TABLE watches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 1,
      topic TEXT NOT NULL,
      last_day TEXT,
      result TEXT,
      UNIQUE (user_id, topic)
    );
    INSERT INTO watches (id, user_id, topic, last_day, result) SELECT id, 1, topic, last_day, result FROM watches_old;
    DROP TABLE watches_old;
  `);
}

// With no user given, lists everyone's (used only by the daily job).
const listWatches = uid => uid === undefined
  ? db.prepare('SELECT * FROM watches ORDER BY id').all()
  : db.prepare('SELECT * FROM watches WHERE user_id = ? ORDER BY id').all(uid);

function addWatch(uid, topic) {
  const text = String(topic || '').trim().slice(0, 200);
  if (!text) return { saved: false, reason: 'No topic given' };
  if (listWatches(uid).length >= MAX_WATCHES) return { saved: false, reason: `Limit of ${MAX_WATCHES} watches reached; remove one first` };
  db.prepare('INSERT OR IGNORE INTO watches (user_id, topic) VALUES (?, ?)').run(uid, text);
  return { saved: true, topic: text };
}

function removeWatch(uid, id) {
  return { removed: db.prepare('DELETE FROM watches WHERE id = ? AND user_id = ?').run(Number(id), uid).changes > 0 };
}

let running = false;

async function runBriefing(now = new Date()) {
  const local = new Date(now.getTime() + 3 * 3600000); // Nairobi is UTC+3
  const today = local.toISOString().slice(0, 10);
  if (running || local.getUTCHours() < BRIEFING_HOUR) return;
  running = true;

  try {
    let fresh = 0;
    for (const watch of listWatches().filter(w => w.last_day !== today)) {
      try {
        const result = await webSearch(`Latest from the past few days: ${watch.topic}`);
        db.prepare('UPDATE watches SET last_day = ?, result = ? WHERE id = ?').run(today, result, watch.id);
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
  runBriefing();
  setInterval(runBriefing, 30 * 60000);
}

module.exports = { addWatch, removeWatch, listWatches, runBriefing, startBriefings };
