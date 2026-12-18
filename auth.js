// Accounts and login. Passwords are stored only as salted scrypt hashes;
// session tokens are random and stored only as SHA-256 hashes, so a copy of ren.db
// cannot be used to log in.
const crypto = require('crypto');
const db = require('./db');

const MAX_USERS = Number(process.env.MAX_USERS) || 2;
const SESSION_DAYS = 30;
const COOKIE = 'ren_session';

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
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
`);

const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function checkPassword(password, stored) {
  const [kind, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const a = crypto.scryptSync(password, salt, 64);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const DUMMY_HASH = hashPassword('not-a-real-password');

const publicUser = u => u && { id: u.id, username: u.username, name: u.name, role: u.role };
const userCount = () => db.prepare('SELECT COUNT(*) n FROM users').get().n;
const listUsers = () => db.prepare('SELECT id, username, name, role, created_at FROM users ORDER BY id').all();
const getUser = id => publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));

function validate({ username, name, password }) {
  if (!/^[a-z0-9_.-]{3,24}$/i.test(String(username || ''))) return 'Username must be 3 to 24 letters, digits, dot, dash or underscore';
  const n = String(name || '').trim();
  if (!n || n.length > 40) return 'Name must be 1 to 40 characters';
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) return 'Password must be 8 to 128 characters';
  return null;
}

// The first account is the admin. After that only an admin adds users, up to MAX_USERS.
function createUser({ username, name, password }, role = 'user') {
  const problem = validate({ username, name, password });
  if (problem) return { ok: false, error: problem };
  if (userCount() >= MAX_USERS) return { ok: false, error: `Ren is limited to ${MAX_USERS} users` };
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) return { ok: false, error: 'That username is taken' };
  const first = userCount() === 0;
  const { lastInsertRowid } = db.prepare('INSERT INTO users (username, name, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(String(username).toLowerCase(), String(name).trim(), hashPassword(password), first ? 'admin' : role);
  return { ok: true, user: getUser(Number(lastInsertRowid)) };
}

// Five wrong passwords lock that username and address for 15 minutes.
const failures = new Map();
function locked(key) {
  const f = failures.get(key);
  return f && f.count >= 5 && Date.now() - f.last < 15 * 60000;
}

function login(username, password, ip = '') {
  const key = `${String(username).toLowerCase()}|${ip}`;
  if (locked(key)) return { ok: false, error: 'Too many attempts. Try again in 15 minutes.' };
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || ''));
  const good = checkPassword(String(password || ''), row ? row.password_hash : DUMMY_HASH) && row;
  if (!good) {
    const f = failures.get(key) || { count: 0 };
    failures.set(key, { count: f.count + 1, last: Date.now() });
    return { ok: false, error: 'Wrong username or password' };
  }
  failures.delete(key);
  return { ok: true, user: publicUser(row), token: newSession(row.id) };
}

function newSession(userId) {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha(token), userId, expires);
  return token;
}

function readCookie(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}

function userFromRequest(req) {
  const token = readCookie(req);
  if (!token) return null;
  const row = db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .get(sha(token), new Date().toISOString());
  return publicUser(row);
}

// On a public site the cookie is only sent over HTTPS.
const secure = () => (process.env.PUBLIC_HOST || process.env.RENDER_EXTERNAL_HOSTNAME ? '; Secure' : '');
const setCookie = (res, token) =>
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure()}`);
const clearCookie = res =>
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure()}`);

function logout(req) {
  const token = readCookie(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
}

// Changing a password signs out every other device.
function changePassword(userId, current, next, keepToken) {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!row || !checkPassword(String(current || ''), row.password_hash)) return { ok: false, error: 'Current password is wrong' };
  return setPassword(userId, next, keepToken);
}

function setPassword(userId, next, keepToken) {
  if (typeof next !== 'string' || next.length < 8 || next.length > 128) return { ok: false, error: 'Password must be 8 to 128 characters' };
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), userId);
  if (keepToken) db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, sha(keepToken));
  else db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  return { ok: true };
}

// Express middleware.
function attachUser(req, res, next) { req.user = userFromRequest(req); next(); }
function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in required' });
  next();
}
function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

module.exports = {
  MAX_USERS, createUser, login, logout, listUsers, getUser, userCount, changePassword, setPassword,
  attachUser, requireUser, requireAdmin, setCookie, clearCookie, readCookie, userFromRequest,
};
