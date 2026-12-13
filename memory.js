// What Ren knows about Yorn, and the conversation so far. Stored in ren.db.
const db = require('./db');

db.exec(`
  CREATE TABLE IF NOT EXISTS facts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content TEXT NOT NULL UNIQUE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

function remember(content) {
  const text = String(content || '').trim().slice(0, 300);
  if (!text) return { saved: false, reason: 'Nothing to save' };
  db.prepare('INSERT OR IGNORE INTO facts (content) VALUES (?)').run(text);
  return { saved: true, content: text };
}

function forget(id) {
  return { forgotten: db.prepare('DELETE FROM facts WHERE id = ?').run(Number(id)).changes > 0 };
}

function listFacts() {
  return db.prepare('SELECT * FROM facts ORDER BY id DESC').all();
}

function addExchange(userText, renText) {
  const insert = db.prepare('INSERT INTO messages (role, content) VALUES (?, ?)');
  insert.run('user', userText);
  insert.run('assistant', renText);
}

function recentMessages(limit = 16) {
  return db.prepare('SELECT role, content FROM messages ORDER BY id DESC LIMIT ?').all(limit).reverse();
}

function clearMessages() {
  db.prepare('DELETE FROM messages').run();
}

module.exports = { remember, forget, listFacts, addExchange, recentMessages, clearMessages };
