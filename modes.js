const db = require('./db');

async function registerMode(name) {
  const exists = await db.get('SELECT * FROM modes WHERE name = ?', name);
  if (!exists) {
    await db.run('INSERT INTO modes (name, active) VALUES (?, 0) ON CONFLICT DO NOTHING', name);
    console.log(`Mode registered: ${name}`);
  }
}

async function setActiveMode(name) {
  // Auto-register if missing: prevents an inconsistent "no active mode" state
  await db.run('INSERT INTO modes (name, active) VALUES (?, 0) ON CONFLICT DO NOTHING', name);
  await db.run('UPDATE modes SET active = 0');
  const result = await db.run('UPDATE modes SET active = 1 WHERE name = ?', name);
  if (result.changes === 0) {
    console.warn(`setActiveMode: mode "${name}" not found after insert`);
    return false;
  }
  console.log(`Switched to mode: ${name}`);
  return true;
}

const getActiveMode = () => db.get('SELECT * FROM modes WHERE active = 1');

module.exports = { registerMode, setActiveMode, getActiveMode };
