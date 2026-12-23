// Authentication and account-creation regression tests. node test/auth.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ren-auth-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.MAX_USERS = '2';

const db = require('../db');
const auth = require('../auth');

(async () => {
  let pass = 0;
  const ok = (condition, message) => { assert.ok(condition, message); pass++; };
  try {
    await db.ready;
    const attempts = await Promise.all(Array.from({ length: 8 }, (_, i) => {
      const username = `user${i}`;
      return auth.createUser({ username, name: `User ${i}`, password: 'correct-horse-123' }).then(result => ({ username, result }));
    }));
    const created = attempts.filter(x => x.result.ok);
    ok(created.length === 2, 'concurrent account creation never exceeds MAX_USERS');
    const users = await auth.listUsers();
    ok(users.length === 2, 'database contains exactly the allowed number of accounts');
    ok(users.filter(x => x.role === 'admin').length === 1, 'exactly one first-account admin is created');
    const firstOnly = await auth.createUser({ username: 'third', name: 'Third', password: 'correct-horse-123' }, 'user', true);
    ok(!firstOnly.ok, 'one-time setup cannot create a later account');
    const login = await auth.login(created[0].username, 'correct-horse-123', '127.0.0.1');
    ok(login.ok && login.token, 'valid password authenticates with an opaque session token');
    const wrong = await auth.login(created[0].username, 'wrong-password', '127.0.0.1');
    ok(!wrong.ok, 'wrong password is rejected');
    const long = await auth.login(created[0].username, 'x'.repeat(129), '127.0.0.1');
    ok(!long.ok, 'oversized password is rejected before scrypt');
    console.log(`${pass} passed, 0 failed`);
  } finally {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
