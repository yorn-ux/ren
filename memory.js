// What Ren knows about each user, and their conversation so far. Always filtered by
// user so one account never sees another's data.
const db = require('./db');

async function remember(uid, content) {
  const text = String(content || '').trim().slice(0, 300);
  if (!text) return { saved: false, reason: 'Nothing to save' };
  await db.run('INSERT INTO facts (user_id, content) VALUES (?, ?) ON CONFLICT DO NOTHING', uid, text);
  return { saved: true, content: text };
}

async function forget(uid, id) {
  return { forgotten: (await db.run('DELETE FROM facts WHERE id = ? AND user_id = ?', Number(id), uid)).changes > 0 };
}

// Edits one fact. A fact that would duplicate another one is refused.
async function editFact(uid, id, content) {
  const text = String(content || '').trim().slice(0, 300);
  if (!text) return { ok: false, error: 'A fact cannot be empty' };
  if (await db.get('SELECT 1 FROM facts WHERE user_id = ? AND content = ? AND id != ?', uid, text, Number(id))) return { ok: false, error: 'Ren already has that fact' };
  const r = await db.run('UPDATE facts SET content = ? WHERE id = ? AND user_id = ?', text, Number(id), uid);
  return r.changes ? { ok: true, content: text } : { ok: false, error: 'No such fact' };
}

// Forget every fact that mentions a word. Without confirm it only counts them.
async function forgetTopic(uid, topic, confirm) {
  const word = String(topic || '').trim().slice(0, 60);
  if (word.length < 2) return { ok: false, error: 'Type at least two letters' };
  const like = `%${word.replace(/[\\%_]/g, m => '\\' + m)}%`;
  const hits = await db.all("SELECT id, content FROM facts WHERE user_id = ? AND content LIKE ? ESCAPE '\\'", uid, like);
  if (!confirm) return { ok: true, count: hits.length, preview: hits.slice(0, 5).map(h => h.content) };
  for (const h of hits) await db.run('DELETE FROM facts WHERE id = ? AND user_id = ?', h.id, uid);
  return { ok: true, count: hits.length, forgotten: true };
}

const listFacts = uid => db.all('SELECT * FROM facts WHERE user_id = ? ORDER BY id DESC', uid);

async function addExchange(uid, userText, renText) {
  await db.run('INSERT INTO messages (user_id, role, content) VALUES (?, ?, ?)', uid, 'user', userText);
  await db.run('INSERT INTO messages (user_id, role, content) VALUES (?, ?, ?)', uid, 'assistant', renText);
}

async function recentMessages(uid, limit = 16) {
  return (await db.all('SELECT role, content FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?', uid, limit)).reverse();
}

async function clearMessages(uid) {
  await db.run('DELETE FROM messages WHERE user_id = ?', uid);
}

module.exports = { remember, forget, editFact, forgetTopic, listFacts, addExchange, recentMessages, clearMessages };
