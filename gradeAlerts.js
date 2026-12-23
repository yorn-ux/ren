// Sends one push when a grade or category starts losing after enough trades (see gradeReview.js).
// It tells Yorn once per group; if the group recovers and later turns negative again, it tells him again.
const db = require('./db');
const { reviewPerformance } = require('./learning');
const { notifyUser } = require('./push');

async function announceGradeReviews(userIds, send = (uid, title, body) => notifyUser(uid, 'review', title, body, '/#journal')) {
  const sent = [];
  for (const uid of [...new Set(userIds)]) {
    const review = await reviewPerformance(uid);
    const now = new Map((review.suggestions || []).map(s => [s.group, s]));
    const prefix = `gradealert:${uid}:`;
    const stored = await db.all('SELECT key FROM state WHERE key LIKE ?', prefix + '%');
    for (const row of stored) if (!now.has(row.key.slice(prefix.length))) await db.run('DELETE FROM state WHERE key = ?', row.key);   // recovered: re-arm
    const known = new Set(stored.map(r => r.key.slice(prefix.length)));
    const fresh = [...now].filter(([group]) => !known.has(group));
    if (!fresh.length) continue;
    // One push per user: the most specific group first (category and grade), then the all-category line.
    fresh.sort((x, y) => (x[0].startsWith('all|') ? 1 : 0) - (y[0].startsWith('all|') ? 1 : 0));
    await send(uid, 'Ren review: a grade is losing', fresh.map(([, s]) => s.message).join(' '));
    for (const [group, s] of fresh) { await db.run('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', prefix + group, String(s.trades)); sent.push({ uid, group }); }
  }
  return sent;
}

module.exports = { announceGradeReviews };
