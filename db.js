// One small database layer for two engines. Set DATABASE_URL (a Neon connection
// string) to use Postgres; otherwise Ren uses the local SQLite file ren.db.
// All SQL is written with ? placeholders and is async: await db.get / all / run / insert.
const URL = process.env.DATABASE_URL;
const isPg = !!URL;

let engine;

if (isPg) {
  const { Pool, types } = require('pg');
  types.setTypeParser(20, v => Number(v));            // COUNT() and bigints as numbers
  types.setTypeParser(1700, v => Number(v));
  types.setTypeParser(1114, v => v.slice(0, 19));     // timestamps as 'YYYY-MM-DD HH:MM:SS' (UTC), like SQLite

  const pool = new Pool({ connectionString: URL, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 20000 });
  pool.on('error', err => console.log('Database connection dropped:', err.message));

  // ? becomes $1, $2 ...; LIKE becomes ILIKE (SQLite's LIKE ignores case); SQLite column types become Postgres ones.
  const translate = sql => {
    let n = 0;
    return sql
      .replace(/\bCURRENT_TIMESTAMP\b/g, "(NOW() AT TIME ZONE 'UTC')")   // always UTC, whatever the session timezone
      .replace(/\?/g, () => '$' + (++n))
      .replace(/\bLIKE\b/g, 'ILIKE')
      .replace(/INTEGER PRIMARY KEY AUTOINCREMENT/g, 'SERIAL PRIMARY KEY')
      .replace(/\bDATETIME\b/g, 'TIMESTAMP')
      .replace(/\bREAL\b/g, 'DOUBLE PRECISION');
  };
  const transient = err => /terminated|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE/i.test(err.message || '');

  // Neon pauses idle databases and may drop a pooled connection: retry once.
  const make = runner => async (sql, params = []) => {
    try { return await runner.query(translate(sql), params); }
    catch (err) {
      if (!transient(err) || runner !== pool) throw err;
      return runner.query(translate(sql), params);
    }
  };
  const wrap = q => ({
    async get(sql, ...p) { return (await q(sql, p)).rows[0]; },
    async all(sql, ...p) { return (await q(sql, p)).rows; },
    async run(sql, ...p) { return { changes: (await q(sql, p)).rowCount }; },
    async insert(sql, ...p) { return Number((await q(`${sql} RETURNING id`, p)).rows[0].id); },
    async exec(sql) { await q(sql, []); },
  });
  engine = {
    ...wrap(make(pool)),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(wrap(make(client)));
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally { client.release(); }
    },
    async hasColumn(table, column) {
      const r = await pool.query('SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2', [table, column]);
      return r.rowCount > 0;
    },
    addColumnSql: (table, column, def) => `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${def.replace(/\bDATETIME\b/g, 'TIMESTAMP').replace(/\bREAL\b/g, 'DOUBLE PRECISION')}`,
    async close() { await pool.end(); },
  };
} else {
  const Database = require('better-sqlite3');
  const raw = new Database(process.env.DB_PATH || 'ren.db');
  // Async transaction callbacks yield between statements; queue SQLite transactions so
  // concurrent BEGIN IMMEDIATE calls cannot block the event loop waiting on each other.
  let transactionQueue = Promise.resolve();
  const q = {
    get: (sql, p) => raw.prepare(sql).get(...p),
    all: (sql, p) => raw.prepare(sql).all(...p),
    run: (sql, p) => ({ changes: raw.prepare(sql).run(...p).changes }),
    insert: (sql, p) => Number(raw.prepare(sql).run(...p).lastInsertRowid),
  };
  const wrap = () => ({
    async get(sql, ...p) { return q.get(sql, p); },
    async all(sql, ...p) { return q.all(sql, p); },
    async run(sql, ...p) { return q.run(sql, p); },
    async insert(sql, ...p) { return q.insert(sql, p); },
    async exec(sql) { raw.exec(sql); },
  });
  engine = {
    ...wrap(),
    async transaction(fn) {
      let release;
      const previous = transactionQueue;
      transactionQueue = new Promise(resolve => { release = resolve; });
      await previous;
      try {
        raw.exec('BEGIN IMMEDIATE');
        try { const out = await fn(wrap()); raw.exec('COMMIT'); return out; }
        catch (err) { raw.exec('ROLLBACK'); throw err; }
      } finally { release(); }
    },
    async hasColumn(table, column) { return raw.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column); },
    addColumnSql: (table, column, def) => `ALTER TABLE ${table} ADD COLUMN ${column} ${def}`,
    async close() { raw.close(); },
  };
}

const db = engine;
db.isPg = isPg;

async function ensureColumn(table, column, definition) {
  try {
    if (!(await db.hasColumn(table, column))) {
      await db.exec(db.addColumnSql(table, column, definition));
      console.log(`Migrated: added ${column} column to ${table}`);
    }
  } catch (err) {
    console.log(`Migration check failed for ${table}.${column}:`, err.message);
  }
}
db.ensureColumn = ensureColumn;

// Every table lives here, so the schema is created once, before anything runs.
async function init() {
  await db.exec(`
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
    CREATE TABLE IF NOT EXISTS trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 1,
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
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS facts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 1,
      content TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, content)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 1,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 1,
      title TEXT NOT NULL,
      due_at TEXT NOT NULL,
      early_at TEXT,
      early_sent INTEGER DEFAULT 0,
      due_sent INTEGER DEFAULT 0,
      done INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS watches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 1,
      topic TEXT NOT NULL,
      last_day TEXT,
      result TEXT,
      UNIQUE (user_id, topic)
    );
    CREATE TABLE IF NOT EXISTS subscriptions (
      user_id INTEGER PRIMARY KEY,
      plan TEXT NOT NULL,
      period_end TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      plan TEXT NOT NULL,
      amount INTEGER NOT NULL,
      reference TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      decided_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS invoice_reference ON invoices (reference) WHERE status IN ('pending', 'paid');
    CREATE TABLE IF NOT EXISTS usage (
      user_id INTEGER NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day)
    );
    CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      decision TEXT NOT NULL,
      reason TEXT NOT NULL,
      score INTEGER,
      context TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      label TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS trade_reviews (
      trade_id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      symbol TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      taken INTEGER DEFAULT 0,
      result TEXT,
      r REAL,
      detail TEXT,
      done INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS donchian_trades (
      variant TEXT NOT NULL,
      symbol TEXT NOT NULL,
      signal_time INTEGER NOT NULL,
      exit_time INTEGER NOT NULL,
      direction TEXT NOT NULL,
      r REAL NOT NULL,
      PRIMARY KEY (variant, symbol, signal_time)
    );
    CREATE TABLE IF NOT EXISTS user_settings (
      user_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (user_id, key)
    );
  `);

  // Older local databases: add columns that newer versions expect.
  await ensureColumn('trades', 'entry_alert_sent', 'INTEGER DEFAULT 0');
  await ensureColumn('trades', 'mode', "TEXT DEFAULT 'pulse'");
  await ensureColumn('trades', 'context', 'TEXT');
  await ensureColumn('trades', 'closed_at', 'DATETIME');
  await ensureColumn('trades', 'opened_at', 'DATETIME');
  await ensureColumn('trades', 'notes', 'TEXT');
  await ensureColumn('trades', 'result_r', 'REAL');              // set when a trade closes without a fixed target
  await ensureColumn('trades', 'user_id', 'INTEGER DEFAULT 1');   // old rows belong to user 1, the first account
  await ensureColumn('messages', 'user_id', 'INTEGER DEFAULT 1');
  await ensureColumn('reminders', 'user_id', 'INTEGER DEFAULT 1');

  // SQLite files from before accounts: these two tables had a UNIQUE on one column only.
  if (!isPg) {
    for (const [table, cols, copy] of [
      ['facts', 'id, user_id, content, created_at', 'id, 1, content, created_at'],
      ['watches', 'id, user_id, topic, last_day, result', 'id, 1, topic, last_day, result'],
    ]) {
      if (await db.hasColumn(table, 'user_id')) continue;
      await db.exec(`ALTER TABLE ${table} RENAME TO ${table}_old`);
      await db.exec(table === 'facts'
        ? 'CREATE TABLE facts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL DEFAULT 1, content TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE (user_id, content))'
        : 'CREATE TABLE watches (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL DEFAULT 1, topic TEXT NOT NULL, last_day TEXT, result TEXT, UNIQUE (user_id, topic))');
      await db.exec(`INSERT INTO ${table} (${cols}) SELECT ${copy} FROM ${table}_old; DROP TABLE ${table}_old`);
    }
  }

  await db.exec('CREATE INDEX IF NOT EXISTS messages_user ON messages (user_id, id)');
  await db.exec('CREATE INDEX IF NOT EXISTS trades_user ON trades (user_id, status)');
  await db.exec("UPDATE trades SET mode = 'pulse' WHERE mode IS NULL OR TRIM(mode) = ''");
}

db.ready = init().catch(err => {
  console.error('Database setup failed:', err.message);
  process.exit(1);
});

module.exports = db;
