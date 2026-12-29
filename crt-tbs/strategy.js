// CRT (Candle Range Theory) + TBS (Turtle Soup), version 1. Rules are frozen: see crt-tbs/README.md.
// Deterministic. No indicators, no filters beyond the ones listed there, and no language model.
const RULES = Object.freeze({
  minRR: 1.5,
  minRangeToAdr: 1.0,
  adrDays: 14,
  tick: 0.01,          // the stop sits this far beyond the sweep wick
});
const M15 = 900;
const dayKey = t => new Date(t * 1000).toISOString().slice(0, 10);          // UTC calendar day
const isWeekday = t => ![0, 6].includes(new Date(t * 1000).getUTCDay());

// 5m (or 15m) candles to 15m. Saturday and Sunday (UTC) are not trading days and are dropped.
function to15m(candles) {
  const out = [];
  for (const c of candles) {
    if (!isWeekday(c.t)) continue;
    const t = Math.floor(c.t / M15) * M15, last = out.at(-1);
    if (last && last.t === t) { last.high = Math.max(last.high, c.high); last.low = Math.min(last.low, c.low); last.close = c.close; }
    else out.push({ t, open: c.open, high: c.high, low: c.low, close: c.close });
  }
  return out;
}

function groupDays(candles) {
  const days = [];
  for (const c of candles) {
    const day = dayKey(c.t);
    if (days.at(-1)?.day !== day) days.push({ day, candles: [], high: c.high, low: c.low });
    const d = days.at(-1);
    d.candles.push(c); d.high = Math.max(d.high, c.high); d.low = Math.min(d.low, c.low);
  }
  return days;
}

// The range for days[i], from completed days only: the previous day's high and low, and the average range of the
// 14 completed days that end with that previous day.
function rangeFor(days, i) {
  if (i < RULES.adrDays) return null;
  const prev = days[i - 1];
  const adr = days.slice(i - RULES.adrDays, i).reduce((a, d) => a + (d.high - d.low), 0) / RULES.adrDays;
  return { pdh: prev.high, pdl: prev.low, adr, wide: prev.high - prev.low >= RULES.minRangeToAdr * adr };
}

// At most one trade for one day. Candles are read in order and only up to the confirmation close.
// prevClose is the close of the last candle before the day. spread and slippage are the assumed 1x costs: they are
// used only to judge whether a stop and target are acceptable.
function findSignal(candles, { pdh, pdl }, prevClose, { spread, slippage }) {
  const notes = [];
  let above = false, below = false;          // has each side been traded beyond today
  let sweepHigh = null, sweepLow = null;     // a sweep waiting for its close back inside
  let last = prevClose;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    above ||= c.high > pdh; below ||= c.low < pdl;
    if (above && below) return { signal: null, outcome: 'ambiguous', notes };

    // A sweep starts when price goes beyond the level from inside. It lasts that 15 minutes and the next 15, by the
    // clock: if the next candle is missing, a later one cannot stand in for it.
    if (sweepHigh && c.t > sweepHigh.start + M15) sweepHigh = null;
    if (sweepLow && c.t > sweepLow.start + M15) sweepLow = null;
    if (!sweepHigh && c.high > pdh && last <= pdh) sweepHigh = { start: c.t, extreme: c.high };
    if (!sweepLow && c.low < pdl && last >= pdl) sweepLow = { start: c.t, extreme: c.low };
    if (sweepHigh) sweepHigh.extreme = Math.max(sweepHigh.extreme, c.high);
    if (sweepLow) sweepLow.extreme = Math.min(sweepLow.extreme, c.low);
    last = c.close;

    const short = sweepHigh && c.close < pdh, long = !short && sweepLow && c.close > pdl;
    if (!short && !long) continue;
    const sweep = short ? sweepHigh : sweepLow;
    const direction = short ? 'SELL' : 'BUY';
    const stop = Math.round((sweep.extreme + (short ? RULES.tick : -RULES.tick)) * 100) / 100;
    const target = short ? pdl : pdh;
    const entry = short ? c.close - slippage : c.close + spread + slippage;          // what a fill would cost at 1x
    const risk = short ? stop - entry : entry - stop;
    const room = short ? stop - (c.close + spread) : c.close - stop;                 // not already through the stop
    if (short) sweepHigh = null; else sweepLow = null;
    if (!(risk > 0) || !(room > 0)) { notes.push('skip_stop_invalid'); continue; }
    const rr = (short ? entry - target : target - entry) / risk;
    if (rr < RULES.minRR) { notes.push('skip_rr'); continue; }
    return { signal: { direction, index: i, close: c.close, stop, target, sweepExtreme: sweep.extreme, entryTime: c.t + M15, rr }, outcome: 'trade', notes };
  }
  return { signal: null, outcome: 'no_setup', notes };
}

// Candles are bid prices. Buys fill and are stopped against ask and bid as a broker would.
// Spread and slippage change the result, never which signals exist. Slippage applies to market fills.
function execute(signal, candles, { spread, slippage, commission = 0 }) {
  const short = signal.direction === 'SELL', { stop, target } = signal;
  const entry = short ? signal.close - slippage : signal.close + spread + slippage;
  let exit = null, reason = null, exitTime = null, exitRaw = null;      // exitRaw: the same exit with no costs
  for (let i = signal.index + 1; i < candles.length && exit === null; i++) {
    const c = candles[i];
    const stopHit = short ? c.high + spread >= stop : c.low <= stop;
    const targetHit = short ? c.low + spread <= target : c.high >= target;
    if (stopHit) {                                    // checked first: order inside a candle is unknown
      const open = short ? c.open + spread : c.open;
      const level = short ? Math.max(stop, open) : Math.min(stop, open);             // a gap exits at the open
      exit = level + (short ? slippage : -slippage); reason = 'stop';
      exitRaw = short ? Math.max(stop, c.open) : Math.min(stop, c.open);
    } else if (targetHit) { exit = target; exitRaw = target; reason = 'target'; }
    if (reason) exitTime = c.t + M15;
  }
  if (exit === null) {
    const c = candles.at(-1);
    exit = short ? c.close + spread + slippage : c.close - slippage; reason = 'end_of_day'; exitTime = c.t + M15;
    exitRaw = c.close;
  }
  // R is measured against this fill's own stop distance.
  const risk = Math.abs(stop - entry);
  const netR = ((short ? entry - exit : exit - entry) - commission) / risk;
  // Cost is what was actually taken out of this trade's price move. A short filled at its stop or target level does not
  // pay the spread there: the spread's effect is in when that level is reached, which only a rerun can show.
  const grossR = (short ? signal.close - exitRaw : exitRaw - signal.close) / risk;
  return { entryPrice: entry, exitPrice: exit, exitReason: reason, exitTime, stopDistance: risk, netR, costR: grossR - netR, grossR };
}

// The whole history for one cost level.
function run(candles15, costs, assumed = costs) {
  const days = groupDays(candles15), trades = [], log = [];
  for (let i = 0; i < days.length; i++) {
    const day = days[i], range = rangeFor(days, i);
    if (!range) { log.push({ day: day.day, outcome: 'warm_up', notes: [] }); continue; }
    if (!range.wide) { log.push({ day: day.day, outcome: 'skip_small_range', notes: [] }); continue; }
    const found = findSignal(day.candles, range, days[i - 1].candles.at(-1).close, assumed);
    log.push({ day: day.day, outcome: found.outcome, notes: found.notes });
    if (!found.signal) continue;
    trades.push({ date: day.day, pdh: range.pdh, pdl: range.pdl, ...found.signal, ...execute(found.signal, day.candles, costs) });
  }
  return { trades, log };
}

module.exports = { RULES, to15m, groupDays, rangeFor, findSignal, execute, run, dayKey };
