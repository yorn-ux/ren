#!/usr/bin/env node
// Replays playbook v5 on 5-minute candles, one market or several together so the shared daily limits apply.
//   node backtest/smc.js data/XAUUSD_M5.csv XAU/USD
//   node backtest/smc.js data/XAUUSD_M5.csv XAU/USD data/US100_M5.csv US100 --from 2026-07-01 --to 2026-12-31
//   --trades out.csv    write every trade
//   --sensitivity       repeat with execution costs at 0x, 1.5x and 2x (same signals)
//   --original-fills    the order handling used for the results of 29 December 2026, kept to reproduce them
//
// Order handling (research/AUDIT.md). Candles are bid prices.
//  - The engine runs at each 15m close and sees only closed candles. An order can fill from the next 5m candle.
//  - A waiting order is cancelled after 2 hours, or if the target is reached before it fills. When one candle
//    reaches both and did not open at the entry, the order of events is unknown and it is cancelled.
//  - On the fill candle only the stop can be judged. A candle reaching stop and target counts as a stop.
//  - A candle opening beyond the stop exits at the open. A position is closed before the weekend.
//  - Buys fill at the ask and exit at the bid, sells the reverse. Slippage on entry and stop.
// NOT modelled: the news filter, changing spreads, and approval delay.
const fs = require('fs');
const crypto = require('crypto');
const { loadCsv } = require('./lib');
const { analyze } = require('../smc');
const { RULES, stopReason, symbolReason } = require('../guards');
const { resolve, costsFor } = require('../strategyConfig');
const { CONFIG } = require('../smcConfig');
const { summarize, describe } = require('../research/stats');
const { weeklyRegime } = require('../research/weeklyEma');

const SIZES = { m15: 900, h1: 3600, h4: 14400, d1: 86400 };
const KEEP = { m5: 600, m15: 300, h1: 300, h4: 200, d1: 200 };
const ORDER_SECONDS = 2 * 3600;
const NAIROBI = t => Math.floor((t + 3 * 3600) / 86400);
const WEEK = t => Math.floor((NAIROBI(t) + 3) / 7);

function simulate(markets, { from = 0, to = Infinity, analyzer = analyze, maxHoldBars = 576, costMultiplier = 1, originalFills = false, regime = null } = {}) {
  const all = markets.map(m => {
    const base = costsFor(resolve(), m.symbol);
    const cost = { spread: base.spread * costMultiplier, slippage: base.slippage * costMultiplier, commission: base.commission * costMultiplier };
    return { ...m, i: 0, tf: { m15: [], h1: [], h4: [], d1: [] }, pending: null, pos: null, seen: new Set(), cost };
  });
  const trades = [], closed = [], fills = [], suggested = {};
  const unfilled = { expired: 0, targetFirst: 0, stopFirst: 0, blockedByLimit: 0 };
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
      const done = { ...p, exit, reason, closedT: bar.t, r: Math.round(((buy ? exit - p.fill : p.fill - exit) - cost.commission) / risk * 1000) / 1000 };
      trades.push(done); closed.push(done); m.pos = null;
    };
    // A stop is a market order: if the candle opens beyond it, the fill is the open.
    const stopExit = (p, buy, gap) => {
      const level = originalFills || !gap ? p.stop : buy ? Math.min(p.stop, bar.open) : Math.max(p.stop, bar.open + cost.spread);
      return level + (buy ? -cost.slippage : cost.slippage);
    };

    if (m.pending && i > m.pending.createdAt) {
      const p = m.pending, buy = p.direction === 'BUY';
      const touched = buy ? bar.low + cost.spread <= p.entry : bar.high >= p.entry;
      const stopped = buy ? bar.low <= p.stop : bar.high + cost.spread >= p.stop;
      const atOpen = buy ? bar.open + cost.spread <= p.entry : bar.open >= p.entry;
      const reached = buy ? bar.high >= p.tp : bar.low + cost.spread <= p.tp;
      const cancel = why => { unfilled[why]++; m.pending = null; };
      if (!originalFills && bar.t >= p.signalT + ORDER_SECONDS) cancel('expired');
      else if (!originalFills && reached && !atOpen) cancel('targetFirst');
      else if (touched && !limits(bar.t, m.symbol)) {
        m.pos = { ...p, fill: p.entry + (buy ? cost.slippage : -cost.slippage), openedAt: i, filledT: bar.t };
        fills.push({ t: bar.t, symbol: m.symbol }); m.pending = null;
        if (stopped) close(stopExit(p, buy, false), 'stop (fill candle)');
      } else if (touched) cancel('blockedByLimit');
      else if (stopped) cancel('stopFirst');
      else if (originalFills && i - p.createdAt >= 24) cancel('expired');
    } else if (m.pos && i > m.pos.openedAt) {
      const p = m.pos, buy = p.direction === 'BUY';
      const stopHit = buy ? bar.low <= p.stop : bar.high + cost.spread >= p.stop;
      const targetHit = buy ? bar.high >= p.tp : bar.low + cost.spread <= p.tp;
      const at = new Date(closeT * 1000);
      // The last candle before a weekend gap counts too: some feeds stop before 21:00 UTC on Friday.
      const next = m.candles[i + 1];
      const friday = at.getUTCDay() === 5 && (at.getUTCHours() >= 21 || (!originalFills && !!next && next.t - bar.t > 36 * 3600));
      if (stopHit) close(stopExit(p, buy, true), 'stop');
      else if (targetHit) close(p.tp, 'target');
      else if (friday || i - p.openedAt >= maxHoldBars) close(buy ? bar.close : bar.close + cost.spread, friday ? 'weekend close' : 'timeout');
    }

    for (const [name, size] of Object.entries(SIZES)) {
      const list = m.tf[name], key = Math.floor(bar.t / size) * size, last = list.at(-1);
      if (last && last.t === key) { last.high = Math.max(last.high, bar.high); last.low = Math.min(last.low, bar.low); last.close = bar.close; }
      else { list.push({ t: key, open: bar.open, high: bar.high, low: bar.low, close: bar.close }); if (list.length > KEEP[name] + 1) list.shift(); }
    }

    if (closeT % 900 || m.pos || m.pending || closeT < from || closeT > to || limits(closeT, m.symbol)) continue;
    if (!originalFills && (suggested[NAIROBI(closeT)] || 0) >= RULES.maxSuggestionsPerDay) continue;
    const forming = { t: closeT, open: bar.close, high: bar.close, low: bar.close, close: bar.close };
    const r = analyzer({ ...m.tf, m5: [...m.candles.slice(Math.max(0, i - KEEP.m5 + 1), i + 1), forming] }, m.symbol, new Date(closeT * 1000), { symbol: m.symbol, allow: regime ? regime(closeT) : undefined });
    if (!r.hasSetup || m.seen.has(r.opportunityId)) continue;
    m.seen.add(r.opportunityId);
    suggested[NAIROBI(closeT)] = (suggested[NAIROBI(closeT)] || 0) + 1;
    m.pending = { symbol: m.symbol, level: r.liquidity?.kind, category: r.category, direction: r.direction, grade: r.grade, score: r.score, session: r.session, entry: r.entry, stop: r.stopLoss, tp: r.takeProfit, createdAt: i, signalT: closeT };
  }
  trades.unfilled = unfilled;
  trades.stillOpen = all.filter(m => m.pos).length;
  return trades;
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
}

function writeTrades(file, trades) {
  const iso = t => (t ? new Date(t * 1000).toISOString() : '');
  const cols = ['symbol', 'direction', 'signal', 'filled', 'closed', 'entry', 'stop', 'target', 'fill', 'exit', 'r', 'reason', 'score', 'grade', 'session', 'level', 'category'];
  const rows = trades.map(t => ({ ...t, signal: iso(t.signalT), filled: iso(t.filledT), closed: iso(t.closedT), target: t.tp }));
  fs.mkdirSync(require('path').dirname(file), { recursive: true });
  fs.writeFileSync(file, [cols.join(','), ...rows.map(t => cols.map(c => t[c] ?? '').join(','))].join('\n'));
}

const hash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
const ordered = trades => [...trades].sort((a, b) => a.closedT - b.closedT).map(t => t.r);

function main(argv, extra = {}) {
  const opts = {}, pairs = [];
  let tradesFile = null, sensitivity = false, dailyFile = null;
  for (let k = 0; k < argv.length; k++) {
    if (argv[k] === '--from') opts.from = Date.parse(`${argv[++k]}T00:00:00Z`) / 1000;
    else if (argv[k] === '--to') opts.to = Date.parse(`${argv[++k]}T23:59:59Z`) / 1000;
    else if (argv[k] === '--trades') tradesFile = argv[++k];
    else if (argv[k] === '--sensitivity') sensitivity = true;
    else if (argv[k] === '--original-fills') opts.originalFills = true;
    else if (argv[k] === '--weekly-ema') dailyFile = argv[++k];
    else pairs.push({ file: argv[k], symbol: argv[++k] });
  }
  if (!pairs.length || pairs.some(p => !p.symbol)) { console.error('Usage: node backtest/smc.js data/XAUUSD_M5.csv XAU/USD [data/US100_M5.csv US100] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--trades out.csv] [--sensitivity] [--original-fills]'); process.exit(2); }
  for (const p of pairs) if (!fs.existsSync(p.file)) { console.error(`${p.file} does not exist. Fetch it first: node backtest/fetch.js ${p.symbol} FROM TO ${p.file} 5m`); process.exit(2); }
  const markets = pairs.map(p => ({ ...p, candles: loadCsv(p.file).candles }));
  for (const m of markets) {
    const step = m.candles.slice(1, 200).map((c, k) => c.t - m.candles[k].t).sort((a, b) => a - b)[50];
    if (step !== 300) { console.error(`${m.file} is not 5-minute data. Fetch it with: node backtest/fetch.js ${m.symbol} FROM TO ${m.file} 5m`); process.exit(2); }
    console.log(`${m.symbol}: ${m.candles.length} candles | data ${hash(fs.readFileSync(m.file))}`);
  }
  console.log(`rules ${hash(JSON.stringify(CONFIG))} | order handling: ${opts.originalFills ? 'ORIGINAL (29 Dec 2026)' : 'corrected'}`);
  if (dailyFile) {
    if (markets.some(m => m.symbol !== 'XAU/USD')) { console.error('The weekly EMA experiment is for Gold (XAU/USD) only.'); process.exit(2); }
    if (!fs.existsSync(dailyFile)) { console.error(`${dailyFile} does not exist. Fetch it with: node backtest/fetch.js XAU/USD 2019-01-01 TO ${dailyFile} 1d`); process.exit(2); }
    opts.regime = weeklyRegime(loadCsv(dailyFile).candles);
    const first = markets[0].candles[0].t;
    if (!opts.regime(first).length || !opts.regime(markets[0].candles.at(-1).t).length) { console.error('The daily file does not cover 20 weeks before the test period and the whole period.'); process.exit(2); }
    console.log(`EXPERIMENT: weekly 20 EMA regime filter | daily data ${hash(fs.readFileSync(dailyFile))}`);
  }
  console.log('This can take a few minutes.\n');
  Object.assign(opts, extra);
  const trades = simulate(markets, opts);
  for (const m of markets) console.log(`${m.symbol}\n${describe(summarize(ordered(trades.filter(t => t.symbol === m.symbol))))}\n`);
  if (markets.length > 1) console.log(`TOGETHER\n${describe(summarize(ordered(trades)))}\n`);
  const u = trades.unfilled;
  console.log(`Orders that never filled: ${u.expired} expired, ${u.targetFirst} target reached first, ${u.stopFirst} stop reached first, ${u.blockedByLimit} blocked by a limit. Still open at the end of the data: ${trades.stillOpen}.`);
  breakdown(trades);
  if (tradesFile) { writeTrades(tradesFile, trades); console.log(`\nTrades written to ${tradesFile}`); }
  if (sensitivity) {
    console.log('\nExecution costs (signals unchanged)');
    for (const x of [0, 1, 1.5, 2]) {
      const s = summarize(ordered(x === 1 ? trades : simulate(markets, { ...opts, costMultiplier: x })));
      console.log(`  ${`${x}x`.padEnd(5)} ${s.trades ? `trades ${s.trades} | net ${s.netR.toFixed(2)}R | expectancy ${s.expectancyR.toFixed(3)}R | profit factor ${s.profitFactor?.toFixed(2) ?? 'n/a'}` : 'no trades'}`);
    }
  }
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { simulate, main };
