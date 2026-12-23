// Replay backtester core. Bar-by-bar, no look-ahead: at every closed 15m bar the engine sees ONLY candles up to that
// bar (the 1h and 4h candles are built from 15m bars up to that moment, the unfinished one is the "forming" candle
// that the engine ignores). Orders created at a bar close can fill from the NEXT bar.
const fs = require('fs');
const { analyze } = require('../strategies');
const { resolve, costsFor } = require('../strategyConfig');
const { clockBlock } = require('../clockFilter');

const M15 = 15 * 60, H1 = 3600, H4 = 4 * 3600;
const NY_CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// ---- data -----------------------------------------------------------------------------------------------
function parseTime(v) {
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) { const n = Number(s); return n > 1e11 ? Math.round(n / 1000) : Math.round(n); }   // epoch seconds or ms
  const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s.replace(' ', 'T') : s.replace(' ', 'T').replace(/\./g, '-') + 'Z');
  if (isNaN(d)) throw new Error('Cannot read time: ' + s);
  return Math.round(d.getTime() / 1000);
}
// CSV with a header. Columns (any order, case-insensitive): time|datetime|date, open, high, low, close [, volume].
// "time" is the candle OPEN time, in UTC. Bid prices (what MT5 exports) are assumed.
function loadCsv(file) {
  const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const sep = lines[0].includes(';') ? ';' : lines[0].includes('\t') ? '\t' : ',';
  const head = lines[0].split(sep).map(x => x.trim().toLowerCase().replace(/[<>"]/g, ''));
  const col = n => head.findIndex(h => h === n || (n === 'time' && ['datetime', 'date', 'timestamp'].includes(h)));
  const ix = { t: col('time'), o: head.indexOf('open'), h: head.indexOf('high'), l: head.indexOf('low'), c: head.indexOf('close') };
  if (Object.values(ix).some(v => v < 0)) throw new Error(`${file}: need columns time, open, high, low, close (found: ${head.join(', ')})`);
  const out = [], warnings = [];
  let malformed = 0, invalidOhlc = 0, duplicateTimes = 0;
  for (const line of lines.slice(1)) {
    const p = line.split(sep);
    let t; try { t = parseTime(p[ix.t]); } catch (e) { malformed++; continue; }
    const c = { t, open: +p[ix.o], high: +p[ix.h], low: +p[ix.l], close: +p[ix.c], volume: 0 };
    if (![c.open, c.high, c.low, c.close].every(Number.isFinite)) { malformed++; continue; }
    if (c.high < Math.max(c.open, c.close, c.low) || c.low > Math.min(c.open, c.close, c.high)) { invalidOhlc++; continue; }
    out.push(c);
  }
  if (malformed) warnings.push(`${malformed} rows with non-numeric OHLC values were ignored`);
  if (invalidOhlc) warnings.push(`${invalidOhlc} rows with inconsistent OHLC high/low values were ignored`);
  out.sort((a, b) => a.t - b.t);
  let clean = out.filter((c, i) => { if (i && c.t === out[i - 1].t) { duplicateTimes++; return false; } return true; });
  if (duplicateTimes) warnings.push(`${duplicateTimes} duplicate candle timestamps were dropped (first row kept)`);
  // Forex closes/opens at 17:00 New York time; Intl handles EST/EDT daylight saving changes.
  // Some providers send flat filler candles during the weekend closure, so drop them.
  const closed = c => {
    const parts = NY_CLOCK.formatToParts(new Date(c.t * 1000));
    const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
    const day = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[p.weekday];
    const minute = Number(p.hour) * 60 + Number(p.minute);
    return day === 6 || (day === 0 && minute < 17 * 60) || (day === 5 && minute >= 17 * 60);
  };
  const before = clean.length; clean = clean.filter(c => !closed(c));
  const dropped = before - clean.length;
  const gapDetails = [];
  const nyClockParts = t => {
    const p = Object.fromEntries(NY_CLOCK.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
    const day = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[p.weekday];
    return { day, minute: Number(p.hour) * 60 + Number(p.minute) };
  };
  for (let i = 1; i < clean.length; i++) {
    const previous = clean[i - 1], current = clean[i], seconds = current.t - previous.t;
    if (seconds <= M15 * 8 || seconds >= 3 * 86400) continue;
    const a = nyClockParts(previous.t), b = nyClockParts(current.t);
    // A normal Forex close-to-open interval (last Friday bars to first Sunday bars) is not a missing-data gap.
    const normalWeekendTransition = a.day === 5 && a.minute >= 16 * 60 && b.day === 0 && b.minute >= 17 * 60 && b.minute <= 19 * 60;
    if (!normalWeekendTransition) gapDetails.push({
      from: previous.t, to: current.t, durationMinutes: Math.round(seconds / 60),
    });
  }
  if (dropped) warnings.push(`${dropped} candles inside the weekend closure (Fri 22:00 to Sun 22:00 UTC) were ignored`);
  if (gapDetails.length) warnings.push(`${gapDetails.length} gaps longer than 2h inside trading days (missing data?)`);
  return { candles: clean, warnings, gaps: gapDetails };
}

// ---- helpers ---------------------------------------------------------------------------------------------
const forming = c => ({ open: c.close, high: c.close, low: c.close, close: c.close, volume: 0 });
function wilderAtr(cs, period = 14) {
  if (cs.length < period + 1) return null;
  const tr = i => Math.max(cs[i].high - cs[i].low, Math.abs(cs[i].high - cs[i - 1].close), Math.abs(cs[i].low - cs[i - 1].close));
  let a = 0; for (let i = 1; i <= period; i++) a += tr(i); a /= period;
  for (let i = period + 1; i < cs.length; i++) a = (a * (period - 1) + tr(i)) / period;
  return a;
}
function efficiency(cs) { let path = 0; for (let i = 1; i < cs.length; i++) path += Math.abs(cs[i].close - cs[i - 1].close); return path ? Math.abs(cs.at(-1).close - cs[0].close) / path : 0; }

// Regimes, computed only from data available at the signal time.
//   trend: 4h efficiency (|net move| / path) over the last 12 completed 4h candles. >=0.45 strong, >=0.25 weak, else ranging.
//   volatility: current 1h ATR vs its own last 500 values. Top quarter high, bottom quarter low, else normal.
const REGIME = { strong: 0.45, weak: 0.25, volWindow: 500, volHigh: 0.75, volLow: 0.25 };
function regimeAt(h4done, h1atrHistory) {
  const eff = h4done.length >= 13 ? efficiency(h4done.slice(-13)) : null;
  const trend = eff === null ? 'unknown' : eff >= REGIME.strong ? 'strong trend' : eff >= REGIME.weak ? 'weak trend' : 'ranging';
  let vol = 'unknown';
  if (h1atrHistory.length >= 50) {
    const win = h1atrHistory.slice(-REGIME.volWindow - 1, -1), cur = h1atrHistory.at(-1);
    const rank = win.filter(v => v <= cur).length / win.length;
    vol = rank >= REGIME.volHigh ? 'high volatility' : rank <= REGIME.volLow ? 'low volatility' : 'normal volatility';
  }
  return { trend, vol, eff };
}

// ---- replay -----------------------------------------------------------------------------------------------
// opts: candles (15m, ascending), symbol ('XAU/USD'|'EUR/USD'), name, config overrides, pendingBars, maxHoldBars,
//       guards (bool), from/to (epoch s, evaluation window), warmup (15m bars before the first evaluation)
function replay(opts) {
  const cfg = resolve(opts.config || {});
  const cost = costsFor(cfg, opts.symbol);
  const pendingBars = opts.pendingBars ?? 8, maxHold = opts.maxHoldBars ?? 192, warmup = opts.warmup ?? 1600;
  const bars = opts.candles;
  const useGuards = opts.guards !== false;
  const trades = [], skipped = { clock: 0, weekendClosed: 0, expired: 0, invalidatedBeforeFill: 0, duplicate: 0, guard: 0, busy: 0 };
  const rejections = {}, signalsSeen = {}, momentumCandidates = new Map(), setupCandidates = new Map();
  const seenOpp = new Set();
  let pending = null, pos = null, nextTradeId = 1;
  const day = { key: null, setups: 0, r: 0 }, streak = { losses: 0, pausedUntil: 0 };

  // incremental higher-timeframe buckets
  const h1 = [], h4 = []; let h1Atr = [];
  const add = (arr, size, c) => {
    const key = Math.floor(c.t / size) * size, last = arr.at(-1);
    if (last && last.t === key) { last.high = Math.max(last.high, c.high); last.low = Math.min(last.low, c.low); last.close = c.close; last.n++; }
    else arr.push({ t: key, open: c.open, high: c.high, low: c.low, close: c.close, volume: 0, n: 1 });
  };

  const ensureDay = key => { if (day.key !== key) { day.key = key; day.setups = 0; day.r = 0; } };
  // Bar OHLC cannot reveal the order of intrabar extremes. On exit bars, record only the
  // conservative known exit-side excursion; on ordinary bars, record both high and low.
  const updateExcursion = (p, b, side = 'both', exitPrice = null) => {
    const risk = Math.abs(p.fill - p.stop);
    if (!risk) return;
    const buy = p.direction === 'BUY';
    if (side === 'both') {
      const favourable = buy ? b.high - p.fill : p.fill - (b.low + cost.spread);
      const adverse = buy ? p.fill - b.low : b.high + cost.spread - p.fill;
      p.mfePrice = Math.max(p.mfePrice || 0, favourable, 0);
      p.maePrice = Math.max(p.maePrice || 0, adverse, 0);
    } else if (exitPrice != null) {
      const signed = buy ? exitPrice - p.fill : p.fill - exitPrice;
      if (side === 'favourable') p.mfePrice = Math.max(p.mfePrice || 0, signed, 0);
      if (side === 'adverse') p.maePrice = Math.max(p.maePrice || 0, -signed, 0);
    }
    p.mfeR = p.mfePrice / risk;
    p.maeR = p.maePrice / risk;
  };

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i], closeT = bar.t + M15;
    // --- 1. manage the order / position using THIS bar (it was created at an earlier bar's close)
    if (pending && i > pending.createdAt) {
      const buy = pending.direction === 'BUY';
      const touched = buy ? bar.low + cost.spread <= pending.entry : bar.high >= pending.entry;      // buy at ask, sell at bid
      const stopFirst = buy ? bar.low <= pending.stop : bar.high + cost.spread >= pending.stop;
      if (touched && !stopFirst) {
        const fill = buy ? pending.entry + cost.slippage : pending.entry - cost.slippage;
        pos = { ...pending, fill, openedAt: i, fillT: bar.t, mfePrice: 0, maePrice: 0, mfeR: 0, maeR: 0 };
        pending = null;
        // same bar as the fill: only the stop is checked (a target touched in the fill bar is ignored: order unknown)
        const stopped = buy ? bar.low <= pos.stop : bar.high + cost.spread >= pos.stop;
        if (stopped) close(pos.stop + (buy ? -cost.slippage : cost.slippage), 'stop (fill bar)', bar);
      } else if (stopFirst) { skipped.invalidatedBeforeFill++; pending = null; }
      else if (i - pending.createdAt >= pendingBars) { skipped.expired++; pending = null; }
    } else if (pos && i > pos.openedAt) {
      const buy = pos.direction === 'BUY';
      const slHit = buy ? bar.low <= pos.stop : bar.high + cost.spread >= pos.stop;
      const tpHit = buy ? bar.high >= pos.tp : bar.low + cost.spread <= pos.tp;
      // If an exit is touched, assume that exit happens before any ambiguous opposite extreme in this bar.
      if (slHit) {
        const exit = pos.stop + (buy ? -cost.slippage : cost.slippage);
        updateExcursion(pos, bar, 'adverse', exit);
        close(exit, tpHit ? 'stop (stop and target in one candle: stop assumed first)' : 'stop', bar);
      } else if (tpHit) {
        updateExcursion(pos, bar, 'favourable', pos.tp);
        close(pos.tp, 'target', bar);
      } else if (i - pos.openedAt >= maxHold) {
        updateExcursion(pos, bar, 'both');
        close(buy ? bar.close : bar.close + cost.spread, 'timeout', bar);
      } else updateExcursion(pos, bar, 'both');
    }
    // Weekend: like the live reminder, a trade is closed before the Friday market close (unless opts.holdWeekend).
    if (!opts.holdWeekend) {
      const wk = new Date(closeT * 1000);
      if (wk.getUTCDay() === 5 && wk.getUTCHours() >= 21) {
        if (pending) { pending = null; skipped.weekendClosed++; }
        if (pos && i > pos.openedAt) close(pos.direction === 'BUY' ? bar.close : bar.close + cost.spread, 'weekend close', bar);
      }
    }
    function close(exit, reason, b) {
      const buy = pos.direction === 'BUY';
      const risk = Math.abs(pos.fill - pos.stop);
      if (reason.startsWith('stop') && i === pos.openedAt) updateExcursion(pos, b, 'adverse', exit);
      const gross = (buy ? exit - pos.fill : pos.fill - exit);
      const r = (gross - cost.commission) / risk;
      const exitSlippageApplied = reason.startsWith('stop') ? cost.slippage : 0;
      trades.push({ ...pos, exit, reason, closedT: b.t, bars: i - pos.openedAt, riskPrice: risk,
        mfeR: Math.round((pos.mfePrice || 0) / risk * 100) / 100, maeR: Math.round((pos.maePrice || 0) / risk * 100) / 100,
        entrySlippageApplied: cost.slippage, exitSlippageApplied, spreadAssumption: cost.spread,
        commissionApplied: cost.commission, commissionModel: 'round-trip amount deducted once, in price units',
        r: Math.round(r * 1000) / 1000, grossR: Math.round((gross / risk) * 1000) / 1000 });
      if (useGuards) { ensureDay(new Date(closeT * 1000).toISOString().slice(0, 10)); day.r += r; if (r < 0) { if (++streak.losses >= 3) { streak.pausedUntil = closeT + 86400; streak.losses = 0; } } else streak.losses = 0; }
      pos = null;
    }

    // --- 2. update the higher timeframes with this closed bar
    add(h1, H1, bar); add(h4, H4, bar);
    const h1Done = h1.length && h1.at(-1).n === 4 ? h1 : h1.slice(0, -1);
    if (h1Done.length >= 15 && h1.at(-1).n === 4 && (h1Atr.length === 0 || h1Atr.at(-1).t !== h1.at(-1).t)) h1Atr.push({ t: h1.at(-1).t, v: wilderAtr(h1Done.slice(-60)) });

    // --- 3. look for a setup at this bar's close
    if (i < warmup || (opts.from && closeT < opts.from) || (opts.to && closeT > opts.to) || pending || pos) { if ((pending || pos) && i >= warmup) skipped.busy++; continue; }
    const k = new Date((closeT) * 1000), dkey = k.toISOString().slice(0, 10);
    ensureDay(dkey);
    if (opts.clock !== false && clockBlock(new Date(closeT * 1000))) { skipped.clock++; continue; }
    if (useGuards && (closeT < streak.pausedUntil || day.r <= -2 || day.setups >= 3)) { skipped.guard++; continue; }

    const m15w = bars.slice(Math.max(0, i - 399), i + 1).map(c => ({ open: c.open, high: c.high, low: c.low, close: c.close, volume: 0 }));
    const clean = a => a.map(c => ({ t: c.t, open: c.open, high: c.high, low: c.low, close: c.close, volume: 0 }));
    let h1w = clean(h1.slice(-300)), h4w = clean(h4.slice(-200));
    // a completed bucket gets a dummy forming candle after it, so the engine never treats an unfinished candle as closed
    m15w.push(forming(bar));
    if (h1.at(-1).n === 4) h1w.push(forming(h1.at(-1)));
    if (h4.at(-1).n === 16) h4w.push(forming(h4.at(-1)));
    const r = (opts.analyzer || analyze)({ h4: h4w, h1: h1w, m15: m15w }, opts.name || opts.symbol, new Date(closeT * 1000), { config: opts.config, symbol: opts.symbol });
    for (const [group, counts] of Object.entries(r.diag || {})) {
      if (group === 'momentumEvents' || group === 'setupEvents' || !counts || Array.isArray(counts)) continue;
      for (const [key, n] of Object.entries(counts)) { const kk = group === 'candidates' ? key : `${group}:${key}`; rejections[kk] = (rejections[kk] || 0) + n; }
    }
    for (const event of (r.diag?.momentumEvents || [])) {
      if (event?.candidateId) momentumCandidates.set(event.candidateId, { ...event, symbol: opts.symbol, lastEvaluatedAt: closeT });
    }
    for (const event of (r.diag?.setupEvents || [])) {
      if (event?.candidateId) setupCandidates.set(event.candidateId, { ...event, symbol: opts.symbol, lastEvaluatedAt: closeT });
    }
    if (!r.hasSetup) continue;
    signalsSeen[r.category] = (signalsSeen[r.category] || 0) + 1;
    if (seenOpp.has(r.opportunityId)) { skipped.duplicate++; continue; }
    seenOpp.add(r.opportunityId);
    const h4done = h4.slice(0, h4.at(-1).n === 16 ? undefined : -1);
    const regime = regimeAt(h4done, h1Atr.map(x => x.v));
    const tp = r.ratio === '1:3' ? r.target3R : r.target2R;
    day.setups++;
    pending = { id: nextTradeId++, direction: r.direction, category: r.category, grade: r.grade, score: r.score ?? null, symbol: opts.symbol, entry: r.entry, stop: r.stopLoss, tp,
      plannedNetRR: r.netRR, ratio: r.ratio, opportunityId: r.opportunityId, others: (r.signals.others || []).map(o => o.category).join('+'), sweep: r.signals.sweep, fvg: r.signals.fvg,
      bos: r.signals.bos_h1, trend: regime.trend, vol: regime.vol, signalT: closeT, createdAt: i };
  }
  return { trades, skipped, rejections, signalsSeen, momentumCandidates: [...momentumCandidates.values()], setupCandidates: [...setupCandidates.values()], cost, cfg, openAtEnd: !!(pos || pending) };
}

// ---- statistics -------------------------------------------------------------------------------------------
function stats(list) {
  const n = list.length;
  if (!n) return { trades: 0 };
  const rs = list.map(t => t.r), wins = rs.filter(x => x > 0), losses = rs.filter(x => x <= 0);
  let eq = 0, peak = 0, dd = 0, run = 0, worst = 0;
  for (const x of rs) { eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); if (x <= 0) { run++; worst = Math.max(worst, run); } else run = 0; }
  const gl = Math.abs(losses.reduce((a, b) => a + b, 0));
  const f = v => Math.round(v * 100) / 100;
  return { trades: n, wins: wins.length, winRate: Math.round((wins.length / n) * 1000) / 10, avgR: f(rs.reduce((a, b) => a + b, 0) / n), netR: f(rs.reduce((a, b) => a + b, 0)),
    profitFactor: gl ? f(wins.reduce((a, b) => a + b, 0) / gl) : (wins.length ? null : 0), maxDrawdownR: f(dd), longestLosingStreak: worst, smallSample: n < 30 };
}
const groupBy = (list, fn) => { const m = {}; for (const t of list) (m[fn(t)] = m[fn(t)] || []).push(t); return m; };

module.exports = { loadCsv, replay, stats, groupBy, regimeAt, REGIME, wilderAtr, parseTime };
