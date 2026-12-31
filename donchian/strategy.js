// Donchian Breakout 1H. RULES is version 1, as tested. The live app may pass another of the fixed sets in donchianLive.js.
// Deterministic. No filters, no language model. Candle time is the candle's OPEN time, in UTC.
const RULES = Object.freeze({ entryPeriod: 20, exitPeriod: 10, atrPeriod: 14, atrMultiple: 2.0 });
const H1 = 3600;

// 5m (or other sub-hour) candles to 1H candles, grouped by UTC clock hour.
function to1h(candles) {
  const out = [];
  for (const c of candles) {
    const t = Math.floor(c.t / H1) * H1, last = out.at(-1);
    if (last && last.t === t) { last.high = Math.max(last.high, c.high); last.low = Math.min(last.low, c.low); last.close = c.close; }
    else out.push({ t, open: c.open, high: c.high, low: c.low, close: c.close });
  }
  return out;
}

// Highest high and lowest low of the n completed candles BEFORE candle i. Candle i is never part of its own channel.
function channel(candles, i, n) {
  if (i < n) return null;
  let upper = -Infinity, lower = Infinity;
  for (let k = i - n; k < i; k++) { upper = Math.max(upper, candles[k].high); lower = Math.min(lower, candles[k].low); }
  return { upper, lower };
}

// Wilder's ATR. atr[i] uses candles up to and including i, so it is known once candle i has closed.
function atrSeries(candles, n = RULES.atrPeriod) {
  const out = new Array(candles.length).fill(null);
  let sum = 0, atr = null;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], pc = candles[i - 1].close;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    if (i <= n) { sum += tr; if (i === n) atr = sum / n; }
    else atr = (atr * (n - 1) + tr) / n;
    out[i] = atr;
  }
  return out;
}

// Gold is shut from Friday 17:00 to Sunday 18:00 New York time, and for the 17:00 hour every day.
const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
const openCache = new Map();
function marketHour(t) {
  if (!openCache.has(t)) {
    const p = Object.fromEntries(NY.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
    const h = +p.hour;
    openCache.set(t, !(p.weekday === 'Sat' || (p.weekday === 'Fri' && h >= 17) || (p.weekday === 'Sun' && h < 18) || h === 17));
  }
  return openCache.get(t);
}
// The hour in which the candle after the one at time t should open.
function nextMarketHour(t) { let n = t + H1; while (!marketHour(n)) n += H1; return n; }

// One full pass at one cost level. Candles are bid prices (assumed): buys fill at bid + spread.
function run(candles, { spread, slippage, commission = 0 }, rules = RULES) {
  const atr = atrSeries(candles), trades = [], log = [];
  let position = null, pendingEntry = null, pendingExit = false;

  const close = (c, fill, raw, reason, time) => {
    const long = position.direction === 'LONG';
    const net = ((long ? fill - position.entryPrice : position.entryPrice - fill) - commission) / position.risk;
    const gross = (long ? raw - position.rawEntry : position.rawEntry - raw) / position.risk;
    trades.push({ ...position, exitTime: time, exitPrice: fill, exitReason: reason, holdingHours: (time - position.entryTime) / H1, grossR: gross, costR: gross - net, netR: net });
    position = null; pendingExit = false;
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    let exitedHere = false;

    // 1. Fill an entry decided at the previous close.
    if (pendingEntry) {
      const s = pendingEntry; pendingEntry = null;
      if (c.t > nextMarketHour(s.signalCandle)) log.push({ time: s.signalTime, direction: s.direction, reason: 'entry_candle_missing' });
      else {
        const long = s.direction === 'LONG';
        const entryPrice = long ? c.open + spread + slippage : c.open - slippage;
        const risk = rules.atrMultiple * s.atr;
        position = { direction: s.direction, signalTime: s.signalTime, upper: s.upper, lower: s.lower, atr: s.atr, entryTime: c.t, rawEntry: c.open, entryPrice, risk, stop: long ? entryPrice - risk : entryPrice + risk };
      }
    }

    // 2. At the open: a channel exit decided at the previous close, or a gap through the stop.
    if (position) {
      const long = position.direction === 'LONG';
      const gapped = long ? c.open <= position.stop : c.open + spread >= position.stop;
      if (pendingExit || gapped) {
        close(c, long ? c.open - slippage : c.open + spread + slippage, c.open, gapped ? 'stop' : 'channel_exit', c.t);
        exitedHere = true;
      }
    }

    // 3. The stop inside the candle. A long is stopped on the bid, a short on the ask.
    if (position) {
      const long = position.direction === 'LONG';
      if (long ? c.low <= position.stop : c.high + spread >= position.stop) {
        close(c, long ? position.stop - slippage : position.stop + slippage, position.stop, 'stop', c.t + H1);
        exitedHere = true;
      }
    }

    // 4. At the close: exit signal for an open position, or a new entry signal when flat.
    if (position) {
      const ch = channel(candles, i, rules.exitPeriod);
      if (ch && (position.direction === 'LONG' ? c.close < ch.lower : c.close > ch.upper)) pendingExit = true;
    } else if (!exitedHere) {                       // no new signal from a candle on which a trade was closed
      const ch = channel(candles, i, rules.entryPeriod);
      if (ch && atr[i] > 0) {
        const direction = c.close > ch.upper ? 'LONG' : c.close < ch.lower ? 'SHORT' : null;
        if (direction) pendingEntry = { direction, signalCandle: c.t, signalTime: c.t + H1, upper: ch.upper, lower: ch.lower, atr: atr[i] };
      }
    }
  }

  if (pendingEntry) log.push({ time: pendingEntry.signalTime, direction: pendingEntry.direction, reason: 'no_next_candle' });
  // A position still open at the end is marked at the last close and kept out of the statistics.
  if (position) {
    const c = candles.at(-1), long = position.direction === 'LONG';
    close(c, long ? c.close - slippage : c.close + spread + slippage, c.close, 'open_at_end', c.t + H1);
  }
  return { trades, log };
}

module.exports = { RULES, to1h, channel, atrSeries, marketHour, nextMarketHour, run };
