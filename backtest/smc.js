#!/usr/bin/env node
// Replays playbook v5 on 5-minute candles, one market or several together so the shared daily limits apply.
//   node backtest/smc.js data/XAUUSD_M5.csv XAU/USD
//   node backtest/smc.js data/XAUUSD_M5.csv XAU/USD data/US100_M5.csv US100 --from 2026-07-01 --to 2026-12-31
// At each 15m close (how often Ren scans) the engine sees only candles already closed. Orders can fill from the
// next 5m candle. Spread and slippage come from strategyConfig.js. A candle touching stop and target counts as a stop.
// NOT modelled: the news filter (no historical calendar), changing spreads, and approval delay.
const { loadCsv, stats } = require('./lib');
const { analyze } = require('../smc');
const { RULES, stopReason, symbolReason } = require('../guards');
const { resolve, costsFor } = require('../strategyConfig');

const SIZES = { m15: 900, h1: 3600, h4: 14400, d1: 86400 };
const KEEP = { m5: 600, m15: 300, h1: 300, h4: 200, d1: 200 };
const NAIROBI = t => Math.floor((t + 3 * 3600) / 86400);
const WEEK = t => Math.floor((NAIROBI(t) + 3) / 7);

function simulate(markets, { from = 0, to = Infinity, analyzer = analyze, pendingBars = 24, maxHoldBars = 576 } = {}) {
  const all = markets.map(m => ({ ...m, i: 0, tf: { m15: [], h1: [], h4: [], d1: [] }, pending: null, pos: null, seen: new Set(), cost: costsFor(resolve(), m.symbol) }));
  const trades = [], closed = [], fills = [];
  const limits = (t, symbol) => {
    const today = closed.filter(x => NAIROBI(x.closedT) === NAIROBI(t));
    const pct = list => list.reduce((a, x) => a + x.r * RULES.defaultRiskPct, 0);
    let streak = 0;
    for (let k = today.length - 1; k >= 0 && today[k].r < 0; k--) streak++;
    const bySymbol = {};
    for (const f of fills) if (NAIROBI(f.t) === NAIROBI(t)) bySymbol[f.symbol] = (bySymbol[f.symbol] || 0) + 1;
    const s = { losingStreak: streak, todayPct: pct(today), weekPct: pct(closed.filter(x => WEEK(x.closedT) === WEEK(t))), executedToday: Object.values(bySymbol).reduce((a, b) => a + b, 0), bySymbol };
    return stopReason(s) || symbolReason(s, symbol);
  };

  for (;;) {
    // The market whose next candle is earliest goes first, so the shared limits see events in order.
    const m = all.filter(x => x.i < x.candles.length).sort((a, b) => a.candles[a.i].t - b.candles[b.i].t)[0];
    if (!m) break;
    const i = m.i++, bar = m.candles[i], closeT = bar.t + 300, { cost } = m;

    const close = (exit, reason) => {
      const p = m.pos, buy = p.direction === 'BUY', risk = Math.abs(p.fill - p.stop);
      const done = { ...p, exit, reason, closedT: bar.t, costR: (cost.spread + cost.slippage + cost.commission) / risk, r: Math.round(((buy ? exit - p.fill : p.fill - exit) - cost.commission) / risk * 1000) / 1000 };
      trades.push(done); closed.push(done); m.pos = null;
    };
    if (m.pending && i > m.pending.createdAt) {
      const p = m.pending, buy = p.direction === 'BUY';
      const touched = buy ? bar.low + cost.spread <= p.entry : bar.high >= p.entry;
      const stopped = buy ? bar.low <= p.stop : bar.high + cost.spread >= p.stop;
      if (touched && !limits(bar.t, m.symbol)) {
        m.pos = { ...p, fill: p.entry + (buy ? cost.slippage : -cost.slippage), openedAt: i };
        fills.push({ t: bar.t, symbol: m.symbol }); m.pending = null;
        if (stopped) close(p.stop + (buy ? -cost.slippage : cost.slippage), 'stop (fill candle)');
      } else if (touched || stopped || i - p.createdAt >= pendingBars) m.pending = null;
    } else if (m.pos && i > m.pos.openedAt) {
      const p = m.pos, buy = p.direction === 'BUY';
      const stopHit = buy ? bar.low <= p.stop : bar.high + cost.spread >= p.stop;
      const targetHit = buy ? bar.high >= p.tp : bar.low + cost.spread <= p.tp;
      const friday = new Date(closeT * 1000).getUTCDay() === 5 && new Date(closeT * 1000).getUTCHours() >= 21;
      if (stopHit) close(p.stop + (buy ? -cost.slippage : cost.slippage), 'stop');
      else if (targetHit) close(p.tp, 'target');
      else if (friday || i - p.openedAt >= maxHoldBars) close(buy ? bar.close : bar.close + cost.spread, friday ? 'weekend close' : 'timeout');
    }

    for (const [name, size] of Object.entries(SIZES)) {
      const list = m.tf[name], key = Math.floor(bar.t / size) * size, last = list.at(-1);
      if (last && last.t === key) { last.high = Math.max(last.high, bar.high); last.low = Math.min(last.low, bar.low); last.close = bar.close; }
      else { list.push({ t: key, open: bar.open, high: bar.high, low: bar.low, close: bar.close }); if (list.length > KEEP[name] + 1) list.shift(); }
    }

    if (closeT % 900 || m.pos || m.pending || closeT < from || closeT > to || limits(closeT, m.symbol)) continue;
    const forming = { t: closeT, open: bar.close, high: bar.close, low: bar.close, close: bar.close };
    const r = analyzer({ ...m.tf, m5: [...m.candles.slice(Math.max(0, i - KEEP.m5 + 1), i + 1), forming] }, m.symbol, new Date(closeT * 1000), { symbol: m.symbol });
    if (!r.hasSetup || m.seen.has(r.opportunityId)) continue;
    m.seen.add(r.opportunityId);
    m.pending = { symbol: m.symbol, level: r.liquidity?.kind, category: r.category, direction: r.direction, grade: r.grade, score: r.score, session: r.session, entry: r.entry, stop: r.stopLoss, tp: r.takeProfit, createdAt: i, signalT: closeT };
  }
  return trades;
}

function report(label, list) {
  const s = stats(list);
  if (!s.trades) return console.log(`${label.padEnd(10)} no trades`);
  console.log(`${label.padEnd(10)} trades ${String(s.trades).padStart(4)} | win ${s.winRate}% | net ${s.netR}R | average ${s.avgR}R | profit factor ${s.profitFactor ?? 'n/a'} | max drawdown ${s.maxDrawdownR}R${s.smallSample ? ' | too few trades to judge' : ''}`);
}

// Where the results come from. Small groups prove nothing: a rule changed on one year must hold on another.
function breakdown(list) {
  const groups = {
    Direction: t => t.direction, Session: t => t.session, Grade: t => t.grade, Type: t => t.category,
    'Level swept': t => t.level, 'How it ended': t => t.reason, Month: t => new Date(t.signalT * 1000).toISOString().slice(0, 7),
  };
  for (const [title, key] of Object.entries(groups)) {
    console.log(`\n  ${title}`);
    const by = {};
    for (const t of list) (by[key(t)] ||= []).push(t);
    for (const [name, g] of Object.entries(by).sort()) {
      const net = g.reduce((a, t) => a + t.r, 0), wins = g.filter(t => t.r > 0).length;
      console.log(`    ${String(name).padEnd(22)} trades ${String(g.length).padStart(3)} | win ${String(Math.round(wins / g.length * 100)).padStart(3)}% | net ${net.toFixed(2)}R`);
    }
  }
  if (list.length) console.log(`\n  Spread and slippage cost about ${list.reduce((a, t) => a + t.costR, 0).toFixed(1)}R in total (assumed values).`);
}

if (require.main === module) {
  const args = process.argv.slice(2), opts = {}, pairs = [];
  for (let k = 0; k < args.length; k++) {
    if (args[k] === '--from') opts.from = Date.parse(`${args[++k]}T00:00:00Z`) / 1000;
    else if (args[k] === '--to') opts.to = Date.parse(`${args[++k]}T23:59:59Z`) / 1000;
    else pairs.push({ file: args[k], symbol: args[++k] });
  }
  if (!pairs.length || pairs.some(p => !p.symbol)) { console.error('Usage: node backtest/smc.js data/XAUUSD_M5.csv XAU/USD [data/US100_M5.csv US100] [--from YYYY-MM-DD] [--to YYYY-MM-DD]'); process.exit(2); }
  for (const p of pairs) if (!require('fs').existsSync(p.file)) { console.error(`${p.file} does not exist. Fetch it first: node backtest/fetch.js ${p.symbol} FROM TO ${p.file} 5m`); process.exit(2); }
  const markets = pairs.map(p => ({ ...p, candles: loadCsv(p.file).candles }));
  for (const m of markets) {
    const step = m.candles.slice(1, 200).map((c, k) => c.t - m.candles[k].t).sort((a, b) => a - b)[50];
    if (step !== 300) { console.error(`${m.file} is not 5-minute data. Fetch it with: node backtest/fetch.js ${m.symbol} FROM TO ${m.file} 5m`); process.exit(2); }
    console.log(`${m.symbol}: ${m.candles.length} candles`);
  }
  console.log('This can take a few minutes.\n');
  const trades = simulate(markets, opts);
  for (const m of markets) report(m.symbol, trades.filter(t => t.symbol === m.symbol));
  if (markets.length > 1) report('TOGETHER', trades);
  breakdown(trades);
}

module.exports = { simulate };
