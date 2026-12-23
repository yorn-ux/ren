// Accounts and login. Passwords are stored only as salted scrypt hashes;
// session tokens are random and stored only as SHA-256 hashes, so a copy of ren.db
// cannot be used to log in.
const crypto = require('crypto');
const db = require('./db');

const MAX_USERS = Number(process.env.MAX_USERS) || 2;
const SESSION_DAYS = 30;
const COOKIE = 'ren_session';

const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function scrypt(password, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, (err, key) => err ? reject(err) : resolve(key)));
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${(await scrypt(password, salt)).toString('hex')}`;
}

async function checkPassword(password, stored) {
  const [kind, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !/^[a-f0-9]{128}$/i.test(hash || '')) return false;
  const a = await scrypt(password, salt);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const DUMMY_HASH = hashPassword('not-a-real-password');

const publicUser = u => u && { id: u.id, username: u.username, name: u.name, role: u.role };
const userCount = async () => (await db.get('SELECT COUNT(*) AS n FROM users')).n;
const listUsers = () => db.all('SELECT id, username, name, role, created_at FROM users ORDER BY id');
const getUser = async id => publicUser(await db.get('SELECT * FROM users WHERE id = ?', id));

function validate({ username, name, password }) {
  if (!/^[a-z0-9_.-]{3,24}$/i.test(String(username || ''))) return 'Username must be 3 to 24 letters, digits, dot, dash or underscore';
  const n = String(name || '').trim();
  if (!n || n.length > 40) return 'Name must be 1 to 40 characters';
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) return 'Password must be 8 to 128 characters';
  return null;
}

// The first account is the admin. After that only an admin adds users, up to MAX_USERS.
async function createUser({ username, name, password }, role = 'user') {
  const problem = validate({ username, name, password });
  if (problem) return { ok: false, error: problem };
  const passwordHash = await hashPassword(password);
  return db.transaction(async tx => {
    // Serialize account creation across Postgres processes; SQLite uses BEGIN IMMEDIATE.
    if (db.isPg) await tx.get("SELECT pg_advisory_xact_lock(72419031)");
    const count = (await tx.get('SELECT COUNT(*) AS n FROM users')).n;
    if (count >= MAX_USERS) return { ok: false, error: `Ren is limited to ${MAX_USERS} users` };
    if (await tx.get('SELECT 1 FROM users WHERE username = ?', String(username).toLowerCase())) return { ok: false, error: 'That username is taken' };
    const id = await tx.insert('INSERT INTO users (username, name, password_hash, role) VALUES (?, ?, ?, ?)',
      String(username).toLowerCase(), String(name).trim(), passwordHash, count === 0 ? 'admin' : role);
    return { ok: true, user: publicUser(await tx.get('SELECT * FROM users WHERE id = ?', id)) };
  });
}

// Five wrong passwords lock that username and address for 15 minutes.
const failures = new Map();
function locked(key) {
  const f = failures.get(key);
  return f && f.count >= 5 && Date.now() - f.last < 15 * 60000;
}

async function login(username, password, ip = '') {
  const key = `${String(username).toLowerCase()}|${ip}`;
  if (locked(key)) return { ok: false, error: 'Too many attempts. Try again in 15 minutes.' };
  if (typeof password !== 'string' || password.length > 128) return { ok: false, error: 'Wrong username or password' };
  if (failures.size > 10000) for (const [k, v] of failures) if (Date.now() - v.last > 15 * 60000) failures.delete(k);
  const row = await db.get('SELECT * FROM users WHERE username = ?', String(username || '').toLowerCase());
  const dummy = await DUMMY_HASH;
  const valid = await checkPassword(password, row ? row.password_hash : dummy);
  const good = valid && row;
  if (!good) {
    const f = failures.get(key) || { count: 0 };
    failures.set(key, { count: f.count + 1, last: Date.now() });
    return { ok: false, error: 'Wrong username or password' };
  }
  failures.delete(key);
  return { ok: true, user: publicUser(row), token: await newSession(row.id) };
}

async function newSession(userId) {
  await db.run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha(token), userId, expires);
  return token;
}

function readCookie(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}

async function userFromRequest(req) {
  const token = readCookie(req);
  if (!token) return null;
  const row = await db.get('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
    sha(token), new Date().toISOString());
  return publicUser(row);
}

// On a public site the cookie is only sent over HTTPS.
const secure = () => (process.env.PUBLIC_HOST || process.env.RENDER_EXTERNAL_HOSTNAME ? '; Secure' : '');
const setCookie = (res, token) =>
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure()}`);
const clearCookie = res =>
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure()}`);

async function logout(req) {
  const token = readCookie(req);
  if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', sha(token));
}

// Changing a password signs out every other device.
async function changePassword(userId, current, next, keepToken) {
  const row = await db.get('SELECT * FROM users WHERE id = ?', userId);
  if (!row || !(await checkPassword(String(current || ''), row.password_hash))) return { ok: false, error: 'Current password is wrong' };
  return setPassword(userId, next, keepToken);
}

async function setPassword(userId, next, keepToken) {
  if (typeof next !== 'string' || next.length < 8 || next.length > 128) return { ok: false, error: 'Password must be 8 to 128 characters' };
  await db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(next), userId);
  if (keepToken) await db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', userId, sha(keepToken));
  else await db.run('DELETE FROM sessions WHERE user_id = ?', userId);
  return { ok: true };
}

// Deletes a user and everything that belongs to them. The admin cannot be deleted.
const USER_TABLES = ['sessions', 'facts', 'messages', 'reminders', 'watches', 'trades', 'subscriptions',
  'invoices', 'usage', 'push_subscriptions', 'user_settings'];
async function deleteUser(id) {
  const target = await db.get('SELECT id, role FROM users WHERE id = ?', id);
  if (!target) return { ok: false, error: 'No such user' };
  if (target.role === 'admin') return { ok: false, error: 'The admin account cannot be deleted' };
  await db.transaction(async tx => {
    for (const t of USER_TABLES) await tx.run(`DELETE FROM ${t} WHERE user_id = ?`, id);
    await tx.run('DELETE FROM users WHERE id = ?', id);
  });
  return { ok: true };
}

// Express middleware.
async function attachUser(req, res, next) {
  try { req.user = await userFromRequest(req); next(); } catch (err) { next(err); }
}
function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in required' });
  next();
}
function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

module.exports = {
  MAX_USERS, createUser, login, logout, listUsers, getUser, userCount, changePassword, setPassword, deleteUser,
  attachUser, requireUser, requireAdmin, setCookie, clearCookie, readCookie, userFromRequest,
};
);
  if (kind !== 'scrypt' || !salt || !/^[a-f0-9]{128}$/i.test(hash || '')) return false;
  const a = await scrypt(password, salt);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const DUMMY_HASH = hashPassword('not-a-real-password');

const publicUser = u => u && { id: u.id, username: u.username, name: u.name, role: u.role };
const userCount = async () => (await db.get('SELECT COUNT(*) AS n FROM users')).n;
const listUsers = () => db.all('SELECT id, username, name, role, created_at FROM users ORDER BY id');
const getUser = async id => publicUser(await db.get('SELECT * FROM users WHERE id = ?', id));

function validate({ username, name, password }) {
  if (!/^[a-z0-9_.-]{3,24}$/i.test(String(username || ''))) return 'Username must be 3 to 24 letters, digits, dot, dash or underscore';
  const n = String(name || '').trim();
  if (!n || n.length > 40) return 'Name must be 1 to 40 characters';
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) return 'Password must be 8 to 128 characters';
  return null;
}

// The first account is the admin. After that only an admin adds users, up to MAX_USERS.
async function createUser({ username, name, password }, role = 'user') {
  const problem = validate({ username, name, password });
  if (problem) return { ok: false, error: problem };
  if ((await userCount()) >= MAX_USERS) return { ok: false, error: `Ren is limited to ${MAX_USERS} users` };
  if (await db.get('SELECT 1 FROM users WHERE username = ?', String(username).toLowerCase())) return { ok: false, error: 'That username is taken' };
  const first = (await userCount()) === 0;
  const id = await db.insert('INSERT INTO users (username, name, password_hash, role) VALUES (?, ?, ?, ?)',
    String(username).toLowerCase(), String(name).trim(), hashPassword(password), first ? 'admin' : role);
  return { ok: true, user: await getUser(id) };
}

// Five wrong passwords lock that username and address for 15 minutes.
const failures = new Map();
function locked(key) {
  const f = failures.get(key);
  return f && f.count >= 5 && Date.now() - f.last < 15 * 60000;
}

async function login(username, password, ip = '') {
  const key = `${String(username).toLowerCase()}|${ip}`;
  if (locked(key)) return { ok: false, error: 'Too many attempts. Try again in 15 minutes.' };
  const row = await db.get('SELECT * FROM users WHERE username = ?', String(username || '').toLowerCase());
  const good = checkPassword(String(password || ''), row ? row.password_hash : DUMMY_HASH) && row;
  if (!good) {
    const f = failures.get(key) || { count: 0 };
    failures.set(key, { count: f.count + 1, last: Date.now() });
    return { ok: false, error: 'Wrong username or password' };
  }
  failures.delete(key);
  return { ok: true, user: publicUser(row), token: await newSession(row.id) };
}

async function newSession(userId) {
  await db.run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha(token), userId, expires);
  return token;
}

function readCookie(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}

async function userFromRequest(req) {
  const token = readCookie(req);
  if (!token) return null;
  const row = await db.get('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
    sha(token), new Date().toISOString());
  return publicUser(row);
}

// On a public site the cookie is only sent over HTTPS.
const secure = () => (process.env.PUBLIC_HOST || process.env.RENDER_EXTERNAL_HOSTNAME ? '; Secure' : '');
const setCookie = (res, token) =>
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure()}`);
const clearCookie = res =>
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure()}`);

async function logout(req) {
  const token = readCookie(req);
  if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', sha(token));
}

// Changing a password signs out every other device.
async function changePassword(userId, current, next, keepToken) {
  const row = await db.get('SELECT * FROM users WHERE id = ?', userId);
  if (!row || !checkPassword(String(current || ''), row.password_hash)) return { ok: false, error: 'Current password is wrong' };
  return setPassword(userId, next, keepToken);
}

async function setPassword(userId, next, keepToken) {
  if (typeof next !== 'string' || next.length < 8 || next.length > 128) return { ok: false, error: 'Password must be 8 to 128 characters' };
  await db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(next), userId);
  if (keepToken) await db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', userId, sha(keepToken));
  else await db.run('DELETE FROM sessions WHERE user_id = ?', userId);
  return { ok: true };
}

// Deletes a user and everything that belongs to them. The admin cannot be deleted.
const USER_TABLES = ['sessions', 'facts', 'messages', 'reminders', 'watches', 'trades', 'subscriptions',
  'invoices', 'usage', 'push_subscriptions', 'user_settings'];
async function deleteUser(id) {
  const target = await db.get('SELECT id, role FROM users WHERE id = ?', id);
  if (!target) return { ok: false, error: 'No such user' };
  if (target.role === 'admin') return { ok: false, error: 'The admin account cannot be deleted' };
  await db.transaction(async tx => {
    for (const t of USER_TABLES) await tx.run(`DELETE FROM ${t} WHERE user_id = ?`, id);
    await tx.run('DELETE FROM users WHERE id = ?', id);
  });
  return { ok: true };
}

// Express middleware.
async function attachUser(req, res, next) {
  try { req.user = await userFromRequest(req); next(); } catch (err) { next(err); }
}
function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in required' });
  next();
}
function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

module.exports = {
  MAX_USERS, createUser, login, logout, listUsers, getUser, userCount, changePassword, setPassword, deleteUser,
  attachUser, requireUser, requireAdmin, setCookie, clearCookie, readCookie, userFromRequest,
};
