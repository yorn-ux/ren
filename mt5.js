// MT5 accounts the user has linked by hand: account number and server only. No password is ever
// asked for or stored, and Ren does not connect to the account yet. This is a record of which
// demo or real account the user trades, shown in Settings.
const db = require('./db');

const KINDS = ['demo', 'real'];

function clean({ login, server, broker }) {
  login = String(login || '').trim(); server = String(server || '').trim(); broker = String(broker || '').trim();
  if (!/^\d{4,12}$/.test(login)) return { error: 'The account number is 4 to 12 digits' };
  if (!/^[A-Za-z0-9 ._-]{3,40}$/.test(server)) return { error: 'The server name is 3 to 40 letters, digits, spaces, dots, dashes or underscores' };
  if (broker && !/^[A-Za-z0-9 ._&-]{1,40}$/.test(broker)) return { error: 'The broker name has characters that are not allowed' };
  return { value: { login, server, broker } };
}

async function get(uid, kind) {
  const row = await db.get('SELECT value FROM user_settings WHERE user_id = ? AND key = ?', uid, `mt5_${kind}`);
  try { return row ? JSON.parse(row.value) : null; } catch (e) { return null; }
}

async function set(uid, kind, body) {
  if (!KINDS.includes(kind)) return { ok: false, error: 'Unknown account type' };
  const c = clean(body || {});
  if (c.error) return { ok: false, error: c.error };
  await db.run('INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value', uid, `mt5_${kind}`, JSON.stringify(c.value));
  return { ok: true, ...c.value };
}

async function remove(uid, kind) {
  if (!KINDS.includes(kind)) return { ok: false, error: 'Unknown account type' };
  await db.run('DELETE FROM user_settings WHERE user_id = ? AND key = ?', uid, `mt5_${kind}`);
  return { ok: true };
}

module.exports = { get, set, remove, KINDS };
