// Statistics on a list of trade results in R. The random numbers are seeded, so a rerun gives the same answer.
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
function random(seed) { let s = seed % 2147483647 || 1; return () => (s = (s * 48271) % 2147483647) / 2147483647; }

// block = 1 is the ordinary bootstrap. A longer block keeps winning and losing streaks together.
function bootstrap(rs, { block = 1, draws = 10000, seed = 12345 } = {}) {
  const next = random(seed), n = rs.length, means = new Array(draws);
  const size = Math.min(block, n);
  for (let d = 0; d < draws; d++) {
    let sum = 0;
    for (let taken = 0; taken < n;) {
      const start = Math.floor(next() * (n - size + 1));
      for (let k = 0; k < size && taken < n; k++, taken++) sum += rs[start + k];
    }
    means[d] = sum / n;
  }
  means.sort((a, b) => a - b);
  return { low: means[Math.floor(draws * 0.025)], high: means[Math.floor(draws * 0.975)], notAboveZero: means.filter(m => m <= 0).length / draws };
}

function summarize(rs) {
  if (!rs.length) return { trades: 0 };
  const gain = rs.filter(r => r > 0).reduce((a, b) => a + b, 0), loss = -rs.filter(r => r <= 0).reduce((a, b) => a + b, 0);
  let run = 0, peak = 0, maxDrawdown = 0;
  for (const r of rs) { run += r; peak = Math.max(peak, run); maxDrawdown = Math.max(maxDrawdown, peak - run); }
  return {
    trades: rs.length, winRate: rs.filter(r => r > 0).length / rs.length, netR: run, expectancyR: mean(rs),
    profitFactor: loss ? gain / loss : null, maxDrawdownR: maxDrawdown,
    ci: bootstrap(rs), blockCi: bootstrap(rs, { block: Math.max(1, Math.min(10, Math.floor(rs.length / 5))) }),
  };
}

function describe(s) {
  if (!s.trades) return 'no trades';
  const f = n => `${n >= 0 ? '+' : ''}${n.toFixed(3)}R`;
  return [
    `trades ${s.trades} | win ${(s.winRate * 100).toFixed(1)}% | net ${s.netR.toFixed(2)}R | profit factor ${s.profitFactor === null ? 'n/a' : s.profitFactor.toFixed(2)} | max drawdown ${s.maxDrawdownR.toFixed(2)}R`,
    `expectancy per trade ${f(s.expectancyR)}`,
    `95% interval, single trades   ${f(s.ci.low)} to ${f(s.ci.high)}`,
    `95% interval, blocks of trades ${f(s.blockCi.low)} to ${f(s.blockCi.high)}`,
    `share of block resamples at or below zero: ${(s.blockCi.notAboveZero * 100).toFixed(0)}%`,
    s.trades < 30 ? 'Fewer than 30 trades: the intervals cannot be relied on.' : s.blockCi.low > 0 ? 'The interval is above zero.' : s.blockCi.high < 0 ? 'The interval is below zero: these trades lost.' : 'The interval includes zero: no edge is demonstrated.',
  ].join('\n');
}

module.exports = { summarize, bootstrap, describe };
