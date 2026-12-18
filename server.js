require('dotenv').config();

// Keep the last lines Ren prints so the terminal page can show them live.
const logLines = [];
let logId = 0;
for (const level of ['log', 'warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    const text = args.map(a => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : require('util').inspect(a))).join(' ');
    for (const line of text.split('\n')) {
      logLines.push({ id: ++logId, level, time: new Date().toISOString(), text: line });
    }
    if (logLines.length > 400) logLines.splice(0, logLines.length - 400);
  };
}
const express = require('express');
const path = require('path');
const db = require('./db');
const watchlist = require('./watchlist');
const { getTradeRecommendation } = require('./brain');
const { registerMode } = require('./modes');
const { getPerformanceStats } = require('./outcomes');
const { approveTrade, rejectTrade } = require('./approvals');
const { runScan, isScanning } = require('./scheduler');
const { getMarketStatus } = require('./market_hours');
const memory = require('./memory');
const { buildBriefing } = require('./briefing');
const { chat } = require('./assistant');
const { getCandles } = require('./indicators');
const { transcribe, speech, aiStatus } = require('./groq');
const reminders = require('./reminders');
const watches = require('./watches');
const auth = require('./auth');
const billing = require('./billing');

const app = express();
const PORT = process.env.PORT || 3000;

// Ren holds personal information. By default only this computer may use it. To host it
// on the internet, set PUBLIC_HOST (Render sets RENDER_EXTERNAL_HOSTNAME for you); then
// only that exact address is accepted, over HTTPS, and creating the first account needs
// SETUP_KEY. Checking Host and Origin also stops other websites from calling Ren.
const PUBLIC_HOST = (process.env.PUBLIC_HOST || process.env.RENDER_EXTERNAL_HOSTNAME || '').toLowerCase();
if (PUBLIC_HOST) app.set('trust proxy', 1);
app.use((req, res, next) => {
  const host = (req.headers.host || '').toLowerCase();
  const origin = req.headers.origin;
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  const ok = PUBLIC_HOST
    ? host === PUBLIC_HOST && (!origin || origin === `https://${host}`)
    : local && (!origin || origin === `http://${host}`);
  if (!ok) return res.status(403).json({ error: 'Forbidden' });
  next();
});
app.use(express.json({ limit: '32kb' }));
app.use(auth.attachUser);

// Pages. Anyone not signed in is sent to the login page.
const PUBLIC = path.join(__dirname, 'public');
const page = file => (req, res) => req.user ? res.sendFile(path.join(PUBLIC, file)) : res.redirect('/login');
app.get('/login', (req, res) => req.user ? res.redirect('/') : res.sendFile(path.join(PUBLIC, 'login.html')));
app.get(['/', '/index.html'], page('index.html'));
app.get(['/terminal', '/terminal.html'], page('terminal.html'));
app.use(express.static(PUBLIC, { index: false }));

// Sign in and account setup. The first account created becomes the admin.
function startSession(res, result) {
  if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
  auth.setCookie(res, result.token);
  res.json({ user: result.user });
}
app.get('/api/auth/state', (req, res) => res.json({ needsSetup: auth.userCount() === 0, needsKey: !!PUBLIC_HOST, user: req.user }));
app.post('/api/auth/setup', (req, res) => {
  if (auth.userCount() > 0) return res.status(403).json({ error: 'Ren is already set up. Sign in.' });
  // On a public site, anyone could otherwise claim the admin account first.
  if (PUBLIC_HOST) {
    const key = process.env.SETUP_KEY || '';
    if (!key) return res.status(403).json({ error: 'Set SETUP_KEY in the server settings first, then restart.' });
    const given = Buffer.from(String(req.body?.setupKey || ''));
    const want = Buffer.from(key);
    if (given.length !== want.length || !require('crypto').timingSafeEqual(given, want)) return res.status(403).json({ error: 'Wrong setup key' });
  }
  const made = auth.createUser(req.body || {});
  if (!made.ok) return res.status(400).json({ error: made.error });
  startSession(res, auth.login(req.body.username, req.body.password, req.ip));
});
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const result = auth.login(username, password, req.ip);
  startSession(res, result.ok ? result : { ...result, status: 401 });
});
app.post('/api/auth/logout', (req, res) => { auth.logout(req); auth.clearCookie(res); res.json({ success: true }); });

// Everything below needs a signed-in user.
app.use('/api', auth.requireUser);

app.get('/api/me', (req, res) => res.json({ user: req.user, billing: billing.status(req.user) }));
app.post('/api/auth/password', (req, res) => {
  const r = auth.changePassword(req.user.id, req.body?.current, req.body?.next, auth.readCookie(req));
  res.status(r.ok ? 200 : 400).json(r);
});

app.get('/api/billing', (req, res) => res.json({ ...billing.status(req.user), invoices: billing.listInvoices(req.user.id) }));
app.post('/api/billing/upgrade', (req, res) => {
  const r = billing.requestUpgrade(req.user, req.body?.reference);
  res.status(r.ok ? 200 : 400).json(r);
});

// Admin: add the second user, reset a password, confirm payments.
app.get('/api/admin/users', auth.requireAdmin, (req, res) =>
  res.json({ max: auth.MAX_USERS, users: auth.listUsers().map(u => ({ ...u, plan: billing.status(u).label })) }));
app.post('/api/admin/users', auth.requireAdmin, (req, res) => {
  const r = auth.createUser(req.body || {});
  res.status(r.ok ? 200 : 400).json(r);
});
app.post('/api/admin/users/:id/password', auth.requireAdmin, (req, res) => {
  const target = auth.getUser(Number(req.params.id));
  if (!target || target.id === req.user.id) return res.status(400).json({ error: 'Pick the other user. Change your own password in Settings.' });
  const r = auth.setPassword(target.id, req.body?.password);
  res.status(r.ok ? 200 : 400).json(r);
});
app.get('/api/admin/invoices', auth.requireAdmin, (req, res) => res.json(billing.listAllInvoices()));
app.post('/api/admin/invoices/:id/confirm', auth.requireAdmin, (req, res) => {
  const r = billing.confirmInvoice(Number(req.params.id));
  res.status(r.ok ? 200 : 400).json(r);
});
app.post('/api/admin/invoices/:id/reject', auth.requireAdmin, (req, res) => {
  const r = billing.rejectInvoice(Number(req.params.id));
  res.status(r.ok ? 200 : 400).json(r);
});

app.post('/api/chat', async (req, res) => {
  const message = String(req.body?.message || '').trim().slice(0, 4000);
  if (!message) return res.status(400).json({ error: 'Empty message' });
  const allowed = billing.useMessage(req.user);
  if (!allowed.ok) {
    return res.status(402).json({ error: `You have used today's ${allowed.limit} free messages. Upgrade to Pro in Settings for unlimited chat.` });
  }
  try {
    res.json(await chat(req.user, message));
  } catch (err) {
    console.error('Chat error:', err.message);
    res.status(500).json({ error: 'Chat failed' });
  }
});

// The recording is passed to Groq and not saved.
app.post('/api/transcribe', express.raw({ type: 'audio/*', limit: '10mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No audio received' });
  try {
    res.json({ text: await transcribe(req.body, req.headers['content-type']) });
  } catch (err) {
    console.error('Transcription error:', err.message);
    res.status(500).json({ error: 'the recording could not be processed' });
  }
});

app.get('/api/briefing', (req, res) => res.json({ text: buildBriefing(req.user.id, req.user.name) }));
app.get('/api/reminders', (req, res) => res.json(reminders.listReminders(req.user.id)));
app.delete('/api/reminders/:id', (req, res) => res.json(reminders.completeReminder(req.user.id, req.params.id)));
app.get('/api/watches', (req, res) => res.json(watches.listWatches(req.user.id)));
app.delete('/api/watches/:id', (req, res) => res.json(watches.removeWatch(req.user.id, req.params.id)));
app.post('/api/speak', async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 200);
  const voice = ['daniel', 'troy', 'austin'].includes(req.body?.voice) ? req.body.voice : 'daniel';
  if (!text) return res.status(400).json({ error: 'Nothing to say' });
  try {
    res.type('audio/wav').send(await speech(text, voice));
  } catch (err) {
    console.error(err.message);
    res.status(502).json({ error: 'Voice unavailable' });
  }
});

app.get('/api/history', (req, res) => res.json(memory.recentMessages(req.user.id, 40)));
app.delete('/api/history', (req, res) => { memory.clearMessages(req.user.id); res.json({ success: true }); });

app.get('/api/log', auth.requireAdmin, (req, res) => {
  const since = Number(req.query.since) || 0;
  res.json({ lines: logLines.filter(l => l.id > since).slice(-200), last: logId });
});
app.get('/api/review', (req, res) => res.json(require('./learning').reviewPerformance(req.user.id)));
// Last 48 hourly closes for a market, with the zone and liquidity of its latest setup if there is one.
app.get('/api/chart/:symbol', async (req, res) => {
  try {
    const symbol = req.params.symbol;
    const candles = await getCandles(symbol, '1h', 200);
    const closes = candles.slice(-48).map(c => c.close);
    const back = candles.length > 25 ? candles[candles.length - 25].close : closes[0];
    const last = candles.at(-1).close;
    const trade = db.prepare("SELECT context FROM trades WHERE user_id = ? AND symbol = ? AND status IN ('pending_approval', 'approved', 'open') ORDER BY id DESC LIMIT 1").get(req.user.id, symbol);
    let overlay = null;
    try { overlay = JSON.parse(trade?.context || '{}').overlay || null; } catch (e) {}
    res.json({ closes, price: last, changePct: ((last - back) / back) * 100, overlay });
  } catch (err) {
    console.error(`Chart error for ${req.params.symbol}: ${err.message}`);
    res.status(502).json({ error: 'No chart data right now' });
  }
});

app.get('/api/memory', (req, res) => res.json(memory.listFacts(req.user.id)));
app.delete('/api/memory/:id', (req, res) => res.json(memory.forget(req.user.id, req.params.id)));

app.get('/api/watchlist', (req, res) => res.json(watchlist));
app.get('/api/stats', (req, res) => res.json(getPerformanceStats(req.user.id)));
app.get('/api/status', (req, res) => res.json({ scanning: isScanning(), ai: aiStatus() }));
app.get('/api/market-status/:symbol', (req, res) => res.json(getMarketStatus(req.params.symbol)));

app.get('/api/trades', (req, res) => {
  res.json(db.prepare('SELECT * FROM trades WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(req.user.id));
});

app.post('/api/analyze/:symbol/:name', async (req, res) => {
  const { symbol, name } = req.params;
  try {
    res.json(await getTradeRecommendation(req.user.id, symbol, name));
  } catch (err) {
    console.error(`Error analyzing ${symbol}: ${err.message}`);
    res.status(500).json({ hasSetup: false, error: 'Analysis failed' });
  }
});

function decide(action) {
  return (req, res) => {
    const result = action(req.user.id, Number(req.params.id));
    res.status(result.success ? 200 : 400).json(result);
  };
}
app.post('/api/trades/:id/approve', decide(approveTrade));
app.post('/api/trades/:id/reject', decide(rejectTrade));

app.post('/api/scan', (req, res) => {
  runScan().catch(err => console.error('Scan error:', err));
  res.json({ success: true });
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

['pulse', 'focus', 'grind'].forEach(m => registerMode(m));

const server = app.listen(PORT, PUBLIC_HOST ? '0.0.0.0' : '127.0.0.1');
server.on('listening', () => {
  console.log(`✔ REN dashboard: http://localhost:${PORT}`);
  const missing = ['GROQ_API_KEY', 'TWELVEDATA_API_KEY'].filter(k => !process.env[k]);
  if (missing.length) console.log(`! Missing from .env: ${missing.join(', ')}`);
});
// A second copy would send every reminder and scan twice, so stop it.
server.on('error', err => {
  console.log(err.code === 'EADDRINUSE'
    ? `Ren is already running. Open http://localhost:${PORT}`
    : `Ren could not start: ${err.message}`);
  process.exit(1);
});

module.exports = app;
