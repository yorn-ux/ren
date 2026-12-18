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

const app = express();
const PORT = process.env.PORT || 3000;

// Ren holds personal information, so only this computer may use it. Checking the
// Host and Origin also stops other websites in your browser from calling Ren.
app.use((req, res, next) => {
  const host = req.headers.host || '';
  const origin = req.headers.origin;
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) || (origin && origin !== `http://${host}`)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
});
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/chat', async (req, res) => {
  const message = String(req.body?.message || '').trim().slice(0, 4000);
  if (!message) return res.status(400).json({ error: 'Empty message' });
  try {
    res.json(await chat(message));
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

app.get('/api/briefing', (req, res) => res.json({ text: buildBriefing() }));
app.get('/api/reminders', (req, res) => res.json(reminders.listReminders()));
app.delete('/api/reminders/:id', (req, res) => res.json(reminders.completeReminder(req.params.id)));
app.get('/api/watches', (req, res) => res.json(watches.listWatches()));
app.delete('/api/watches/:id', (req, res) => res.json(watches.removeWatch(req.params.id)));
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

app.get('/api/history', (req, res) => res.json(memory.recentMessages(40)));
app.delete('/api/history', (req, res) => { memory.clearMessages(); res.json({ success: true }); });

app.get('/api/log', (req, res) => {
  const since = Number(req.query.since) || 0;
  res.json({ lines: logLines.filter(l => l.id > since).slice(-200), last: logId });
});
app.get('/terminal', (req, res) => res.sendFile(path.join(__dirname, 'public', 'terminal.html')));
app.get('/api/review', (req, res) => res.json(require('./learning').reviewPerformance()));
// Last 48 hourly closes for a market, with the zone and liquidity of its latest setup if there is one.
app.get('/api/chart/:symbol', async (req, res) => {
  try {
    const symbol = req.params.symbol;
    const candles = await getCandles(symbol, '1h', 200);
    const closes = candles.slice(-48).map(c => c.close);
    const back = candles.length > 25 ? candles[candles.length - 25].close : closes[0];
    const last = candles.at(-1).close;
    const trade = db.prepare("SELECT context FROM trades WHERE symbol = ? AND status IN ('pending_approval', 'approved', 'open') ORDER BY id DESC LIMIT 1").get(symbol);
    let overlay = null;
    try { overlay = JSON.parse(trade?.context || '{}').overlay || null; } catch (e) {}
    res.json({ closes, price: last, changePct: ((last - back) / back) * 100, overlay });
  } catch (err) {
    console.error(`Chart error for ${req.params.symbol}: ${err.message}`);
    res.status(502).json({ error: 'No chart data right now' });
  }
});

app.get('/api/memory', (req, res) => res.json(memory.listFacts()));
app.delete('/api/memory/:id', (req, res) => res.json(memory.forget(req.params.id)));

app.get('/api/watchlist', (req, res) => res.json(watchlist));
app.get('/api/stats', (req, res) => res.json(getPerformanceStats()));
app.get('/api/status', (req, res) => res.json({ scanning: isScanning(), ai: aiStatus() }));
app.get('/api/market-status/:symbol', (req, res) => res.json(getMarketStatus(req.params.symbol)));

app.get('/api/trades', (req, res) => {
  res.json(db.prepare('SELECT * FROM trades ORDER BY id DESC LIMIT 200').all());
});

app.post('/api/analyze/:symbol/:name', async (req, res) => {
  const { symbol, name } = req.params;
  try {
    res.json(await getTradeRecommendation(symbol, name, true));
  } catch (err) {
    console.error(`Error analyzing ${symbol}: ${err.message}`);
    res.status(500).json({ hasSetup: false, error: 'Analysis failed' });
  }
});

function decide(action) {
  return (req, res) => {
    const result = action(Number(req.params.id));
    res.status(result.success ? 200 : 400).json(result);
  };
}
app.post('/api/trades/:id/approve', decide(approveTrade));
app.post('/api/trades/:id/reject', decide(rejectTrade));

app.post('/api/scan', (req, res) => {
  runScan().catch(err => console.error('Scan error:', err));
  res.json({ success: true });
});

app.use((req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

['pulse', 'focus', 'grind'].forEach(m => registerMode(m));

const server = app.listen(PORT, '127.0.0.1');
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
