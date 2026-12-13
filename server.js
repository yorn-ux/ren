require('dotenv').config();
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

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/watchlist', (req, res) => res.json(watchlist));
app.get('/api/stats', (req, res) => res.json(getPerformanceStats()));
app.get('/api/status', (req, res) => res.json({ scanning: isScanning() }));
app.get('/api/market-status/:symbol', (req, res) => res.json(getMarketStatus(req.params.symbol)));

app.get('/api/trades', (req, res) => {
  res.json(db.prepare('SELECT * FROM trades ORDER BY id DESC LIMIT 200').all());
});

app.post('/api/analyze/:symbol/:name', async (req, res) => {
  const { symbol, name } = req.params;
  try {
    res.json(await getTradeRecommendation(symbol, name, true));
  } catch (err) {
    console.error(`Error analyzing ${symbol}:`, err);
    res.status(500).json({ hasSetup: false, error: err.message });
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

app.listen(PORT, () => console.log(`✔ REN dashboard: http://localhost:${PORT}`));

module.exports = app;
