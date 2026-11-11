const Database = require('better-sqlite3');
const db = new Database('ren.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS suggestions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mode TEXT NOT NULL,
    content TEXT NOT NULL,
    confidence TEXT,
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS modes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    active INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS portfolios (
    mode TEXT PRIMARY KEY,
    starting_balance REAL NOT NULL DEFAULT 10000,
    currency TEXT NOT NULL DEFAULT 'USD',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    name TEXT NOT NULL,
    direction TEXT NOT NULL,
    entry REAL NOT NULL,
    stop_loss REAL NOT NULL,
    take_profit REAL NOT NULL,
    ratio TEXT,
    status TEXT DEFAULT 'open',
    mode TEXT DEFAULT 'pulse',
    context TEXT,
    entry_alert_sent INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    closed_at DATETIME
  );
`);

function ensureColumn(table, column, definition) {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some(c => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      console.log(`Migrated: added ${column} column to ${table}`);
    }
  } catch (err) {
    console.log(`Migration check failed for ${table}.${column}:`, err.message);
  }
}

ensureColumn('trades', 'entry_alert_sent', 'INTEGER DEFAULT 0');
ensureColumn('trades', 'mode', "TEXT DEFAULT 'pulse'");
ensureColumn('trades', 'context', 'TEXT');
ensureColumn('trades', 'closed_at', 'DATETIME');

try {
  db.exec("UPDATE trades SET mode = 'pulse' WHERE mode IS NULL OR TRIM(mode) = ''");
} catch (err) {
  console.log('Trade mode backfill failed:', err.message);
}

module.exports = db;
