// What Ren knows about each user, and their conversation so far. Stored in ren.db,
// always filtered by user so one account never sees another's data.
const db = require('./db');

db.exec(`
  CREATE TABLE IF NOT EXISTS facts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL DEFAULT 1,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, content)
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// An older facts table had content UNIQUE on its own and no user_id: rebuild it.
if (!db.prepare('PRAGMA table_info(facts)').all().some(c => c.name === 'user_id')) {
  db.exec(`
    ALTER TABLE facts RENAME TO facts_old;
    CREATE TABLE facts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 1,
      content TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, content)
    );
    INSERT INTO facts (id, user_id, content, created_at) SELECT id, 1, content, created_at FROM facts_old;
    DROP TABLE facts_old;
  `);
}
db.ensureColumn('messages', 'user_id', 'INTEGER DEFAULT 1');
db.exec('CREATE INDEX IF NOT EXISTS messages_user ON messages (user_id, id)');

function remember(uid, content) {
  const text = String(content || '').trim().slice(0, 300);
  if (!text) return { saved: false, reason: 'Nothing to save' };
  db.prepare('INSERT OR IGNORE INTO facts (user_id, content) VALUES (?, ?)').run(uid, text);
  return { saved: true, content: text };
}

function forget(uid, id) {
  return { forgotten: db.prepare('DELETE FROM facts WHERE id = ? AND user_id = ?').run(Number(id), uid).changes > 0 };
}

function listFacts(uid) {
  return db.prepare('SELECT * FROM facts WHERE user_id = ? ORDER BY id DESC').all(uid);
}

function addExchange(uid, userText, renText) {
  const insert = db.prepare('INSERT INTO messages (user_id, role, content) VALUES (?, ?, ?)');
  insert.run(uid, 'user', userText);
  insert.run(uid, 'assistant', renText);
}

function recentMessages(uid, limit = 16) {
  return db.prepare('SELECT role, content FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(uid, limit).reverse();
}

function clearMessages(uid) {
  db.prepare('DELETE FROM messages WHERE user_id = ?').run(uid);
}

module.exports = { remember, forget, listFacts, addExchange, recentMessages, clearMessages };
