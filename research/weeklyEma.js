// Experiment (research/PROTOCOL.md): trade Gold only with the weekly regime.
// Weeks run Monday to Sunday in UTC and count only once finished. EMA of weekly closes, seeded with their average.
const WEEK = 7 * 86400;
const weekOf = t => Math.floor((t + 3 * 86400) / WEEK);          // 1 January 1970 was a Thursday

// Returns t => ['BUY'], ['SELL'] or [] (not enough history, data too old, or exactly on the average).
function weeklyRegime(daily, length = 20) {
  const weeks = [];
  for (const c of daily) {
    if ([0, 6].includes(new Date(c.t * 1000).getUTCDay())) continue;
    const w = weekOf(c.t);
    if (weeks.at(-1)?.week === w) weeks.at(-1).close = c.close;
    else weeks.push({ week: w, close: c.close });
  }
  let ema = null;
  weeks.forEach((w, i) => {
    if (i === length - 1) ema = weeks.slice(0, length).reduce((a, x) => a + x.close, 0) / length;
    else if (i >= length) ema += (w.close - ema) * 2 / (length + 1);
    w.side = ema === null || w.close === ema ? [] : [w.close > ema ? 'BUY' : 'SELL'];
  });
  return t => {
    const now = weekOf(t);
    let lo = 0, hi = weeks.length;                               // first week that is not finished at t
    while (lo < hi) { const mid = (lo + hi) >> 1; if (weeks[mid].week < now) lo = mid + 1; else hi = mid; }
    const last = weeks[lo - 1];
    return !last || now - last.week > 2 ? [] : last.side;
  };
}

module.exports = { weeklyRegime };
