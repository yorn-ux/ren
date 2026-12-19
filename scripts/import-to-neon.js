// Copies everything from a local SQLite file (default ren.db) into the Postgres
// database named by DATABASE_URL. Safe to run twice: rows already there are skipped.
//
//   node scripts/import-to-neon.js            (uses ren.db)
//   node scripts/import-to-neon.js path/to/ren.db
//
// Login sessions are not copied, so everyone signs in once on the new database.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
if (!process.env.DATABASE_URL) {
  console.log('Set DATABASE_URL (your Neon connection string) in .env first.');
  process.exit(1);
}
const fs = require('fs');
const Database = require('better-sqlite3');
const db = require('../db');

const source = process.argv[2] || 'ren.db';
if (!fs.existsSync(source)) { console.log(`Cannot find ${source}`); process.exit(1); }

// Parents first. sessions is skipped on purpose.
const TABLES = ['users', 'subscriptions', 'invoices', 'usage', 'trades', 'facts', 'messages', 'reminders', 'watches', 'modes', 'suggestions', 'state'];
const SERIAL = ['users', 'invoices', 'trades', 'facts', 'messages', 'reminders', 'watches', 'modes', 'suggestions'];

(async () => {
  await db.ready;
  const src = new Database(source, { readonly: true });
  const have = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
  console.log(`Importing ${source} into Postgres...`);

  for (const table of TABLES) {
    if (!have.has(table)) { console.log(`  ${table}: not in the source, skipped`); continue; }
    const cols = src.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    const rows = src.prepare(`SELECT * FROM ${table}`).all();
    let added = 0;
    await db.transaction(async tx => {
      for (const r of rows) {
        const res = await tx.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`, ...cols.map(c => r[c]));
        added += res.changes;
      }
    });
    console.log(`  ${table}: ${added} of ${rows.length} rows copied`);
  }

  // New rows must continue after the highest copied id.
  for (const table of SERIAL) {
    await db.exec(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE((SELECT MAX(id) FROM ${table}), 0) + 1, false)`);
  }
  console.log('Done. Start Ren and sign in with your existing username and password.');
  src.close();
  await db.close();
})().catch(err => { console.log('Import failed:', err.message); process.exit(1); });
