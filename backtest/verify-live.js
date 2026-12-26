#!/usr/bin/env node
// Re-checks the trades Ren recorded in ren.db against your M15 candles:
//   did price really reach the entry (limit fill)?  which came first, the stop or the target?  how big was the stop?
//   node backtest/verify-live.js --db ren.db --m15 data/XAUUSD_M15.csv --symbol XAU/USD --m15 data/EURUSD_M15.csv --symbol EUR/USD
// The candles must cover the trade dates (re-run backtest/fetch.js to extend them). Same-candle stop and target = stop first.
const { loadCsv, wilderAtr } = require('./lib');
const { costsFor } = require('../strategyConfig');
const a = { m15: [], symbol: [] }; const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) { if (argv[i] === '--m15') a.m15.push(argv[++i]); else if (argv[i] === '--symbol') a.symbol.push(argv[++i]); else if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[++i]; }
const data = {}; a.m15.forEach((f, i) => { data[a.symbol[i]] = loadCsv(f).candles; });
const D = require('better-sqlite3')(a.db || 'ren.db');
const rows = D.prepare('select * from trades order by id').all();
const iso = t => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
const out = [];
for (const t of rows) {
  const c = data[t.symbol]; if (!c) { out.push({ id: t.id, note: 'no candles for ' + t.symbol }); continue; }
  const created = Date.parse(t.created_at.replace(' ', 'T') + 'Z') / 1000;
  const start = c.findIndex(x => x.t >= created); if (start < 0) { out.push({ id: t.id, note: 'candles end before this trade' }); continue; }
  const cost = costsFor(t.symbol), buy = t.direction === 'BUY';
  const atr = wilderAtr(c.slice(Math.max(0, start - 60), start).map(x => ({ high: x.high, low: x.low, close: x.close })));
  // Tracker-style: ignores whether the entry was ever reached (what outcomes.js does).
  let tracker = 'open';
  for (let i = start; i < c.length; i++) { const sl = buy ? c[i].low <= t.stop_loss : c[i].high >= t.stop_loss, tp = buy ? c[i].high >= t.take_profit : c[i].low <= t.take_profit; if (sl) { tracker = 'hit_sl ' + iso(c[i].t); break; } if (tp) { tracker = 'hit_tp ' + iso(c[i].t); break; } }
  // Realistic: wait for the entry to be touched first (buy at ask), then stop first, then target.
  let fill = -1, real = 'never filled (while data lasts)';
  for (let i = start; i < c.length; i++) { if (buy ? c[i].low + cost.spread <= t.entry : c[i].high >= t.entry) { fill = i; break; } }
  let mfe = 0;
  if (fill >= 0) {
    real = 'filled, still open';
    for (let i = fill; i < c.length; i++) {
      const sl = buy ? c[i].low <= t.stop_loss : c[i].high + cost.spread >= t.stop_loss, tp = buy ? c[i].high >= t.take_profit : c[i].low + cost.spread <= t.take_profit;
      if (i === fill ? sl : (sl || tp)) { real = sl ? 'STOP first ' + iso(c[i].t) : 'target ' + iso(c[i].t); break; }
      if (tp) { real = 'target ' + iso(c[i].t); break; }
      mfe = Math.max(mfe, buy ? c[i].high - t.entry : t.entry - c[i].low);
    }
  }
  const risk = Math.abs(t.entry - t.stop_loss);
  out.push({ id: t.id, symbol: t.symbol, dir: t.direction, recorded: t.status, 'tracker re-check': tracker, 'entry reached': fill >= 0 ? iso(c[fill].t) : 'NO', 'realistic outcome': real, 'stop size (15m ATR)': atr ? Math.round(risk / atr * 100) / 100 : '-', 'stop size (price)': Math.round(risk * 100000) / 100000 });
}
console.table(out);
