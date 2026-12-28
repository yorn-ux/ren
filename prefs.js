// Small per-user choices that are not notifications: whether Ren uses the name, and the risk per trade
// the user has chosen. Ren never sees an account balance; the risk figure is only a rule that Ren repeats.
const db = require('./db');

const { CONFIG } = require('./smcConfig');

// Nothing above the playbook's maximum can be chosen.
const RISKS = ['0.25', '0.5'].filter(r => Number(r) <= CONFIG.risk.maxRiskPct);

async function getPrefs(uid) {
  const rows = await db.all("SELECT key, value FROM user_settings WHERE user_id = ? AND key LIKE 'pref_%'", uid);
  const set = Object.fromEntries(rows.map(r => [r.key.slice(5), r.value]));
  return { useName: set.use_name !== 'off', riskPct: RISKS.includes(set.risk) ? Number(set.risk) : CONFIG.risk.defaultRiskPct };
}

async function put(uid, key, value) {
  await db.run('INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value', uid, `pref_${key}`, value);
}

async function setPrefs(uid, body = {}) {
  if (typeof body.useName === 'boolean') await put(uid, 'use_name', body.useName ? 'on' : 'off');
  if (body.riskPct !== undefined) {
    if (!RISKS.includes(String(body.riskPct))) return { ok: false, error: `Risk per trade must be ${RISKS.join(' or ')} percent` };
    await put(uid, 'risk', String(body.riskPct));
  }
  return { ok: true, ...(await getPrefs(uid)) };
}

module.exports = { getPrefs, setPrefs, RISKS };
