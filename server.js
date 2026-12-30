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
const { chat, chatPhoto } = require('./assistant');
const { getCandles } = require('./indicators');
const { transcribe, speech, aiStatus } = require('./groq');
const reminders = require('./reminders');
const watches = require('./watches');
const auth = require('./auth');
const billing = require('./billing');
const push = require('./push');
const calendar = require('./calendar');
const newsread = require('./newsread');
const prefs = require('./prefs');
const mt5 = require('./mt5');
const { journal, addNote } = require('./journal');
const { buildDailyReport } = require('./report');

const app = express();
const PORT = process.env.PORT || 3000;

// Ren holds personal information. By default only this computer may use it. To host it
// on the internet, set PUBLIC_HOST (Render sets RENDER_EXTERNAL_HOSTNAME for you); then
// only that exact address is accepted, over HTTPS, and creating the first account needs
// SETUP_KEY. Checking Host and Origin also stops other websites from calling Ren.
// For uptime monitors and the host's own health check. It touches nothing, so it cannot wake the database.
app.get('/health', (req, res) => res.type('text').send('ok'));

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
const smallJson = express.json({ limit: '32kb' });
// Photos are larger; their route reads the body itself, after sign-in is checked.
app.use((req, res, next) => (req.path === '/api/chat/photo' ? next() : smallJson(req, res, next)));
app.use(auth.attachUser);

// Pages. Anyone not signed in is sent to the login page.
const PUBLIC = path.join(__dirname, 'public');
const page = file => (req, res) => req.user ? res.sendFile(path.join(PUBLIC, file)) : res.redirect('/login');
app.get('/login', (req, res) => req.user ? res.redirect('/') : res.sendFile(path.join(PUBLIC, 'login.html')));
app.get(['/', '/index.html'], page('index.html'));
app.get(['/terminal', '/terminal.html'], page('terminal.html'));
app.use(express.static(PUBLIC, {
  index: false,
  // The service worker and manifest must never be served stale, or updates would not reach installed copies.
  setHeaders: (res, file) => { if (/sw\.js$|manifest\.webmanifest$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); },
}));

// Sign in and account setup. The first account created becomes the admin.
function startSession(res, result) {
  if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
  auth.setCookie(res, result.token);
  res.json({ user: result.user });
}
app.get('/api/auth/state', async (req, res) => res.json({ needsSetup: (await auth.userCount()) === 0, needsKey: !!PUBLIC_HOST, user: req.user }));
app.post('/api/auth/setup', async (req, res) => {
  if ((await auth.userCount()) > 0) return res.status(403).json({ error: 'Ren is already set up. Sign in.' });
  // On a public site, anyone could otherwise claim the admin account first.
  if (PUBLIC_HOST) {
    const key = process.env.SETUP_KEY || '';
    if (!key) return res.status(403).json({ error: 'Set SETUP_KEY in the server settings first, then restart.' });
    const given = Buffer.from(String(req.body?.setupKey || ''));
    const want = Buffer.from(key);
    if (given.length !== want.length || !require('crypto').timingSafeEqual(given, want)) return res.status(403).json({ error: 'Wrong setup key' });
  }
  const made = await auth.createUser(req.body || {}, 'user', true);
  if (!made.ok) return res.status(400).json({ error: made.error });
  startSession(res, await auth.login(req.body.username, req.body.password, req.ip));
});
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  const result = await auth.login(username, password, req.ip);
  startSession(res, result.ok ? result : { ...result, status: 401 });
});
app.post('/api/auth/logout', async (req, res) => { await auth.logout(req); auth.clearCookie(res); res.json({ success: true }); });

// Keep-alive timer: GET /tick with the secret TICK_KEY (as ?key=... or a Bearer header).
// Without TICK_KEY the endpoint does not exist.
app.get('/tick', (req, res) => {
  const want = process.env.TICK_KEY || '';
  if (!want) return res.status(404).json({ error: 'Not found' });
  const given = Buffer.from(String(req.query.key || (req.headers.authorization || '').replace(/^Bearer\s+/i, '')));
  const key = Buffer.from(want);
  if (given.length !== key.length || !require('crypto').timingSafeEqual(given, key)) return res.status(401).json({ error: 'Wrong key' });
  require('./tick').tick();
  res.status(202).json({ ok: true });
});

// Everything below needs a signed-in user.
app.use('/api', auth.requireUser);

app.get('/api/me', async (req, res) => res.json({ user: req.user, billing: await billing.status(req.user) }));
app.post('/api/auth/password', async (req, res) => {
  const r = await auth.changePassword(req.user.id, req.body?.current, req.body?.next, auth.readCookie(req));
  res.status(r.ok ? 200 : 400).json(r);
});

app.get('/api/billing', async (req, res) => res.json({ ...(await billing.status(req.user)), invoices: await billing.listInvoices(req.user.id) }));
app.post('/api/billing/upgrade', async (req, res) => {
  const r = await billing.requestUpgrade(req.user, req.body?.reference);
  res.status(r.ok ? 200 : 400).json(r);
});

// Notifications on this user's devices.
app.get('/api/push/key', async (req, res) => res.json({ publicKey: await push.publicKey() }));
app.get('/api/push', async (req, res) => res.json({
  prefs: await push.getPrefs(req.user.id),
  kinds: push.KINDS,
  devices: (await push.devices(req.user.id)).map(d => ({ id: d.id, label: d.label, endpoint: d.endpoint, created_at: d.created_at })),
}));
app.post('/api/push/subscribe', async (req, res) => {
  const r = await push.subscribe(req.user.id, req.body?.subscription, req.body?.label);
  res.status(r.ok ? 200 : 400).json(r);
});
app.post('/api/push/unsubscribe', async (req, res) => res.json(await push.unsubscribe(req.user.id, req.body?.endpoint)));
app.post('/api/push/prefs', async (req, res) => {
  const ok = await push.setPref(req.user.id, req.body?.kind, !!req.body?.enabled);
  res.status(ok ? 200 : 400).json({ ok });
});
app.post('/api/push/test', async (req, res) => {
  const r = await push.notifyUser(req.user.id, 'reminders', 'Ren test', 'Notifications are working on this device.', '/');
  res.json(r);
});

// Admin: add the second user, reset a password, confirm payments.
app.get('/api/admin/users', auth.requireAdmin, async (req, res) =>
  res.json({ max: auth.MAX_USERS, users: await Promise.all((await auth.listUsers()).map(async u => ({ ...u, plan: (await billing.status(u)).label }))) }));
app.post('/api/admin/users', auth.requireAdmin, async (req, res) => {
  const r = await auth.createUser(req.body || {});
  res.status(r.ok ? 200 : 400).json(r);
});
app.post('/api/admin/users/:id/password', auth.requireAdmin, async (req, res) => {
  const target = await auth.getUser(Number(req.params.id));
  if (!target || target.id === req.user.id) return res.status(400).json({ error: 'Pick the other user. Change your own password in Settings.' });
  const r = await auth.setPassword(target.id, req.body?.password);
  res.status(r.ok ? 200 : 400).json(r);
});
app.delete('/api/admin/users/:id', auth.requireAdmin, async (req, res) => {
  const target = await auth.getUser(Number(req.params.id));
  if (!target || target.id === req.user.id) return res.status(400).json({ error: 'Pick the other user. Your own account cannot be deleted.' });
  if (String(req.body?.confirm || '').toLowerCase() !== target.username) return res.status(400).json({ error: 'Type the username to confirm' });
  const r = await auth.deleteUser(target.id);
  res.status(r.ok ? 200 : 400).json(r);
});
const adminTools = require('./admin');
app.get('/api/admin/overview', auth.requireAdmin, async (req, res) => res.json(await adminTools.overview()));
// Plan, sign-out: for the other user only; the admin has no plan and signs out in Settings.
const otherUser = async (req, res) => {
  const target = await auth.getUser(Number(req.params.id));
  if (!target || target.id === req.user.id) { res.status(400).json({ error: 'Pick the other user.' }); return null; }
  return target;
};
app.post('/api/admin/users/:id/pro', auth.requireAdmin, async (req, res) => {
  const t = await otherUser(req, res); if (!t) return;
  const r = await adminTools.grantPro(t.id, req.body?.days); res.status(r.ok ? 200 : 400).json(r);
});
app.delete('/api/admin/users/:id/pro', auth.requireAdmin, async (req, res) => {
  const t = await otherUser(req, res); if (!t) return;
  res.json(await adminTools.revokePro(t.id));
});
app.post('/api/admin/users/:id/signout', auth.requireAdmin, async (req, res) => {
  const t = await otherUser(req, res); if (!t) return;
  res.json(await adminTools.signOutEverywhere(t.id));
});
app.get('/api/admin/invoices', auth.requireAdmin, async (req, res) => res.json(await billing.listAllInvoices()));
app.post('/api/admin/invoices/:id/confirm', auth.requireAdmin, async (req, res) => {
  const r = await billing.confirmInvoice(Number(req.params.id));
  res.status(r.ok ? 200 : 400).json(r);
});
app.post('/api/admin/invoices/:id/reject', auth.requireAdmin, async (req, res) => {
  const r = await billing.rejectInvoice(Number(req.params.id));
  res.status(r.ok ? 200 : 400).json(r);
});

app.post('/api/chat/photo', express.json({ limit: '4mb' }), async (req, res) => {
  const image = String(req.body?.image || '');
  const message = String(req.body?.message || '').trim().slice(0, 4000);
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) return res.status(400).json({ error: 'That is not a photo I can read' });
  const allowed = await billing.useMessage(req.user);
  if (!allowed.ok) {
    return res.status(402).json({ error: `You have used today's ${allowed.limit} free messages. Upgrade to Pro in Settings for unlimited chat.` });
  }
  try {
    res.json(await chatPhoto(req.user, message, image));
  } catch (err) {
    console.error('Photo error:', err.message);
    res.status(500).json({ error: 'Chat failed' });
  }
});

app.post('/api/chat', async (req, res) => {
  const message = String(req.body?.message || '').trim().slice(0, 4000);
  if (!message) return res.status(400).json({ error: 'Empty message' });
  const allowed = await billing.useMessage(req.user);
  if (!allowed.ok) {
    return res.status(402).json({ error: `You have used today's ${allowed.limit} free messages. Upgrade to Pro in Settings for unlimited chat.` });
  }
  // The web page asks for a stream so it can show each step; other callers get one JSON answer.
  const stream = String(req.headers.accept || '').includes('application/x-ndjson');
  const line = data => { if (!res.writableEnded) res.write(JSON.stringify(data) + '\n'); };
  if (stream) {
    res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
  }
  try {
    const answer = await chat(req.user, message, stream ? line : undefined);
    if (!stream) return res.json(answer);
    line(answer);
  } catch (err) {
    console.error('Chat error:', err.message);
    if (!stream) return res.status(500).json({ error: 'Chat failed' });
    line({ error: 'Chat failed' });
  }
  res.end();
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

app.get('/api/briefing', async (req, res) => res.json({ text: await buildBriefing(req.user.id, req.user.name) }));
app.get('/api/reminders', async (req, res) => res.json(await reminders.listReminders(req.user.id)));
app.delete('/api/reminders/:id', async (req, res) => res.json(await reminders.completeReminder(req.user.id, req.params.id)));
app.get('/api/watches', async (req, res) => res.json(await watches.listWatches(req.user.id)));
app.delete('/api/watches/:id', async (req, res) => res.json(await watches.removeWatch(req.user.id, req.params.id)));
app.post('/api/speak', async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 200);
  const voice = ['daniel', 'troy', 'austin', 'hannah'].includes(req.body?.voice) ? req.body.voice : 'daniel';
  if (!text) return res.status(400).json({ error: 'Nothing to say' });
  try {
    res.type('audio/wav').send(await speech(text, voice));
  } catch (err) {
    console.error(err.message);
    res.status(502).json({ error: 'Voice unavailable' });
  }
});

app.get('/api/history', async (req, res) => res.json(await memory.recentMessages(req.user.id, 40)));
app.delete('/api/history', async (req, res) => { await memory.clearMessages(req.user.id); res.json({ success: true }); });

app.get('/api/log', auth.requireAdmin, (req, res) => {
  const since = Number(req.query.since) || 0;
  res.json({ lines: logLines.filter(l => l.id > since).slice(-200), last: logId });
});
app.get('/api/review', async (req, res) => res.json(await require('./learning').reviewPerformance(req.user.id)));
// Last 48 hourly closes for a market, with the zone and liquidity of its latest setup if there is one.
app.get('/api/chart/:symbol', async (req, res) => {
  try {
    const symbol = req.params.symbol;
    const candles = await getCandles(symbol, '1h', 200);
    const closes = candles.slice(-48).map(c => c.close);
    const back = candles.length > 25 ? candles[candles.length - 25].close : closes[0];
    const last = candles.at(-1).close;
    const trade = await db.get("SELECT context FROM trades WHERE user_id = ? AND symbol = ? AND status IN ('pending_approval', 'approved', 'open') ORDER BY id DESC LIMIT 1", req.user.id, symbol);
    let overlay = null;
    try { overlay = JSON.parse(trade?.context || '{}').overlay || null; } catch (e) {}
    res.json({ closes, price: last, changePct: ((last - back) / back) * 100, overlay });
  } catch (err) {
    console.error(`Chart error for ${req.params.symbol}: ${err.message}`);
    res.status(502).json({ error: 'No chart data right now' });
  }
});

app.get('/api/memory', async (req, res) => res.json(await memory.listFacts(req.user.id)));
app.delete('/api/memory/:id', async (req, res) => res.json(await memory.forget(req.user.id, req.params.id)));

app.get('/api/watchlist', (req, res) => res.json(watchlist));
app.get('/api/stats', async (req, res) => res.json(await getPerformanceStats(req.user.id)));
app.get('/api/status', (req, res) => res.json({ scanning: isScanning(), ai: aiStatus(), ...(req.user.role === 'admin' ? { keepalive: require('./tick').status(), keepaliveOn: !!process.env.TICK_KEY } : {}) }));
app.get('/api/market-status/:symbol', (req, res) => res.json(getMarketStatus(req.params.symbol)));

app.get('/api/trades', async (req, res) => {
  res.json(await db.all('SELECT * FROM trades WHERE user_id = ? ORDER BY id DESC LIMIT 200', req.user.id));
});

app.post('/api/analyze/:symbol/:name', async (req, res) => {
  const { symbol, name } = req.params;
  if (!watchlist.some(a => a.symbol === String(symbol).toUpperCase())) {
    return res.status(400).json({ hasSetup: false, unsupportedSymbol: true, error: `Ren supports analysis only for ${watchlist.map(a => a.symbol).join(', ')}.` });
  }
  try {
    res.json(await getTradeRecommendation(req.user.id, symbol, name));
  } catch (err) {
    console.error(`Error analyzing ${symbol}: ${err.message}`);
    res.status(500).json({ hasSetup: false, error: 'Analysis failed' });
  }
});

function decide(action) {
  return async (req, res) => {
    const result = await action(req.user.id, Number(req.params.id));
    res.status(result.success ? 200 : 400).json(result);
  };
}
app.post('/api/trades/:id/approve', decide(approveTrade));
app.post('/api/trades/:id/reject', decide(rejectTrade));

app.post('/api/scan', (req, res) => {
  runScan(true).catch(err => console.error('Scan error:', err));
  res.json({ success: true });
});

// ---- Pages: news, journal, memory, settings, trade detail ----
app.get('/api/calendar', async (req, res) => res.json(await calendar.getCalendar()));
app.get('/api/news-read', async (req, res) => res.json(await newsread.get()));
app.get('/api/rules', async (req, res) => { const g = require('./guards'); res.json({ rules: g.RULES, today: await g.state(req.user.id) }); });
app.get('/api/report', async (req, res) => res.json({ report: await buildDailyReport(req.user.id) }));
app.post('/api/trades/:id/note', async (req, res) => {
  const r = await addNote(req.user.id, req.params.id, req.body?.note);
  res.status(r.ok ? 200 : 400).json(r);
});
app.get('/api/prefs', async (req, res) => res.json(await prefs.getPrefs(req.user.id)));
app.post('/api/prefs', async (req, res) => {
  const r = await prefs.setPrefs(req.user.id, req.body || {});
  res.status(r.ok ? 200 : 400).json(r);
});
app.get('/api/journal', async (req, res) => res.json(await journal(req.user.id, Math.min(365, Math.max(1, Number(req.query.days) || 30)))));

// Which connections are set up. Only yes or no, never a key.
app.get('/api/connections', async (req, res) => {
  const cal = await calendar.getCalendar();
  const devices = (await push.devices(req.user.id)).length;
  res.json([
    { name: 'Price data (Twelve Data)', status: process.env.TWELVEDATA_API_KEY ? 'connected' : 'missing' },
    { name: 'AI brain (Groq)', status: process.env.GROQ_API_KEY ? 'connected' : 'missing' },
    { name: 'AI backup (Gemini)', status: process.env.GEMINI_API_KEY ? 'connected' : 'not set' },
    { name: 'Economic calendar', status: cal.available ? 'connected' : 'unavailable' },
    { name: 'Phone and desktop alerts', status: devices ? `on, ${devices} device${devices === 1 ? '' : 's'}` : 'not set' },
    ...(await Promise.all(['demo', 'real'].map(async kind => {
      const a = await mt5.get(req.user.id, kind);
      return { name: `MT5 ${kind} account`, kind, status: a ? 'linked' : 'not linked', detail: a ? `${a.login} · ${a.server}${a.broker ? ' · ' + a.broker : ''}` : '', account: a };
    }))),
  ]);
});

app.post('/api/mt5/:kind', async (req, res) => {
  const r = await mt5.set(req.user.id, req.params.kind, req.body);
  res.status(r.ok ? 200 : 400).json(r);
});
app.delete('/api/mt5/:kind', async (req, res) => {
  const r = await mt5.remove(req.user.id, req.params.kind);
  res.status(r.ok ? 200 : 400).json(r);
});
app.put('/api/memory/:id', async (req, res) => {
  const r = await memory.editFact(req.user.id, req.params.id, req.body?.content);
  res.status(r.ok ? 200 : 400).json(r);
});
app.post('/api/memory/forget-topic', async (req, res) => {
  const r = await memory.forgetTopic(req.user.id, req.body?.topic, req.body?.confirm === true);
  res.status(r.ok ? 200 : 400).json(r);
});

// The last day of 15-minute closes for one of your trades, for the detail chart.
app.get('/api/trades/:id/chart', async (req, res) => {
  const t = await db.get('SELECT symbol FROM trades WHERE id = ? AND user_id = ?', Number(req.params.id), req.user.id);
  if (!t) return res.status(404).json({ error: 'No such trade' });
  try {
    const closes = (await getCandles(t.symbol, '15m', 300)).slice(-96).map(c => c.close);
    res.json({ closes, price: closes.at(-1) });
  } catch (err) {
    console.error(`Trade chart error: ${err.message}`);
    res.status(502).json({ error: 'No chart data right now' });
  }
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// Nothing starts until the database is ready.
const ready = db.ready.then(async () => {
  for (const m of ['pulse', 'focus', 'grind']) await registerMode(m);
  return app.listen(PORT, PUBLIC_HOST ? '0.0.0.0' : '127.0.0.1');
});
const server = { on(event, fn) { ready.then(s => s.on(event, fn)); } };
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

// Hosts stop Ren with SIGTERM on every restart or deploy: close the database cleanly first.
process.on('SIGTERM', async () => {
  console.log('Shutting down...');
  try { (await ready).close(); await db.close(); } catch (e) {}
  process.exit(0);
});

module.exports = app;
module.exports.ready = ready;
