// Phone and desktop notifications (Web Push). Each user registers their own devices,
// and every alert goes only to that user's devices. They can switch each kind on or off.
const webpush = require('web-push');
const db = require('./db');
const { notify } = require('./notify');

const KINDS = {
  setups: 'New setups to approve',
  entries: 'Price reached an entry',
  outcomes: 'Trade results',
  reminders: 'Reminders',
  briefing: 'Morning briefing',
  news: 'High-impact news, 30 minutes before',
  weekend: 'Weekend close reminder',
  summary: 'Daily summary, evening',
  review: 'A grade is losing after 10 trades',
};
// Everything is on unless the user turns it off, except these, which start off.
const DEFAULT_OFF = new Set(['summary']);

// Wrapped so tests can swap it for a fake.
const transport = { send: (...args) => webpush.sendNotification(...args) };

const hosted = () => !!(process.env.PUBLIC_HOST || process.env.RENDER_EXTERNAL_HOSTNAME);

// Browsers only ever give out addresses on their own push services. Accepting only those
// stops anyone from making the server send requests to other places.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];
function validEndpoint(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some(re => re.test(u.hostname));
  } catch { return false; }
}

// The signing keys come from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY if set. Otherwise Ren makes a
// pair once and keeps it in the database, so they survive restarts.
let ready;
function init() {
  ready ||= (async () => {
    await db.ready;
    let pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
    if (!pub || !priv) {
      const get = async k => (await db.get('SELECT value FROM state WHERE key = ?', k))?.value;
      pub = await get('vapid_public'); priv = await get('vapid_private');
      if (!pub || !priv) {
        ({ publicKey: pub, privateKey: priv } = webpush.generateVAPIDKeys());
        await db.run('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING', 'vapid_public', pub);
        await db.run('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING', 'vapid_private', priv);
        pub = await get('vapid_public'); priv = await get('vapid_private');
      }
    }
    const host = process.env.PUBLIC_HOST || process.env.RENDER_EXTERNAL_HOSTNAME;
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || (host ? `https://${host}` : 'mailto:ren@example.com'), pub, priv);
    return pub;
  })();
  return ready;
}
const publicKey = () => init();

async function getPrefs(uid) {
  const rows = await db.all("SELECT key, value FROM user_settings WHERE user_id = ? AND key LIKE 'notify_%'", uid);
  const set = Object.fromEntries(rows.map(r => [r.key.slice(7), r.value]));
  return Object.fromEntries(Object.keys(KINDS).map(k => [k, DEFAULT_OFF.has(k) ? set[k] === 'on' : set[k] !== 'off']));
}

async function setPref(uid, kind, enabled) {
  if (!KINDS[kind]) return false;
  const key = `notify_${kind}`;
  const stored = DEFAULT_OFF.has(kind) ? (enabled ? 'on' : null) : (enabled ? null : 'off');
  if (stored === null) await db.run('DELETE FROM user_settings WHERE user_id = ? AND key = ?', uid, key);
  else await db.run('INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value', uid, key, stored);
  return true;
}

async function subscribe(uid, sub, label) {
  const endpoint = sub?.endpoint, p256dh = sub?.keys?.p256dh, auth = sub?.keys?.auth;
  if (!validEndpoint(endpoint) || !p256dh || !auth) return { ok: false, error: 'That device cannot receive notifications' };
  const mine = await db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ? AND endpoint != ?', uid, endpoint);
  if (mine.n >= 10) return { ok: false, error: 'Too many devices. Remove one first.' };
  // The same browser may switch accounts, so the newest sign-in owns the device.
  await db.run(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, label) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label`,
    uid, endpoint, String(p256dh).slice(0, 200), String(auth).slice(0, 100), String(label || '').slice(0, 60));
  return { ok: true };
}

async function unsubscribe(uid, endpoint) {
  return { removed: (await db.run('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', uid, String(endpoint || ''))).changes > 0 };
}

const devices = uid => db.all('SELECT id, endpoint, label, created_at FROM push_subscriptions WHERE user_id = ? ORDER BY id', uid);

// Sends to every device the user registered. Returns how many accepted it.
async function sendToDevices(uid, payload) {
  await init();
  let sent = 0;
  for (const s of await db.all('SELECT * FROM push_subscriptions WHERE user_id = ?', uid)) {
    try {
      await transport.send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600, urgency: 'high' });
      sent++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) await db.run('DELETE FROM push_subscriptions WHERE id = ?', s.id); // device uninstalled
      else console.log(`Push to a device failed (${err.statusCode || err.message})`);
    }
  }
  return sent;
}

// kind: one of KINDS. url: where tapping the notification opens inside Ren.
async function notifyUser(uid, kind, title, body, url = '/') {
  try {
    if (!(await getPrefs(uid))[kind]) return { sent: 0, skipped: 'off' };
    const sent = await sendToDevices(uid, { title, body, url, tag: kind });
    if (!sent && !hosted()) {
      // Running on the admin's own computer with no phone registered: use the desktop toast.
      const user = await db.get('SELECT role FROM users WHERE id = ?', uid);
      if (user?.role === 'admin') notify(title, body);
    }
    return { sent };
  } catch (err) {
    console.log('Notification failed:', err.message);
    return { sent: 0, error: err.message };
  }
}

// items: [{ userId, text }]. One notification per user, so nobody sees another's trades.
async function notifyEach(items, kind, title, url = '/') {
  const byUser = new Map();
  for (const i of items) byUser.set(i.userId, [...(byUser.get(i.userId) || []), i.text]);
  for (const [uid, texts] of byUser) await notifyUser(uid, kind, title, texts.join('. '), url);
}

module.exports = { transport, KINDS, publicKey, getPrefs, setPref, subscribe, unsubscribe, devices, notifyUser, notifyEach, validEndpoint };
