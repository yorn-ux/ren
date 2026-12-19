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

module.exports = { remember, forget, listFacts, addExchange, recentMessages, clearMessages };
