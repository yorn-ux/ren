// Candidate outcome study: a much larger sample than the handful of trades Ren actually takes.
// Every unique candidate whose M15 confirmation was reached (before the too_far / stop / RR filters) is turned into a
// stand-alone hypothetical trade: limit order at the engine's entry, the engine's stop, a FIXED 2R target, same costs and
// intrabar rules as the replay, no guards, no "busy" rule, one trade per order block (deduplicated by opportunityId).
// This answers "do these entries have an edge at all, and which kinds do not?" without waiting for more live trades.
// Benchmarks use the SAME stop distances: random entry times in the same direction (the null), and the opposite direction
// at the signal time (a wrong-way check). Nothing here changes what Ren trades.

const TP_R = 2, PENDING_BARS = 8, MAX_HOLD = 192;

function simulate(bars, i0, order, cost, mode) {
  // order: { direction, entry, stop }. mode 'limit' waits for price to touch the entry; 'market' enters at the next open.
  const buy = order.direction === 'BUY';
  let pos = null, mfe = 0;
  for (let i = i0 + 1; i < bars.length; i++) {
    const bar = bars[i];
    if (!pos) {
      let fillAt;
      if (mode === 'market') fillAt = buy ? bar.open + cost.spread : bar.open;
      else {
        const touched = buy ? bar.low + cost.spread <= order.entry : bar.high >= order.entry;
        const stopFirst = buy ? bar.low <= order.stop : bar.high + cost.spread >= order.stop;
        if (stopFirst) return { filled: false, why: 'invalidated' };
        if (!touched) { if (i - i0 >= PENDING_BARS) return { filled: false, why: 'expired' }; continue; }
        fillAt = buy ? order.entry + cost.slippage : order.entry - cost.slippage;
      }
      if (buy ? order.stop >= fillAt : order.stop <= fillAt) return { filled: false, why: 'bad' };
      const risk = Math.abs(fillAt - order.stop); if (!(risk > 0)) return { filled: false, why: 'bad' };
      pos = { fill: fillAt, risk, tp: fillAt + (buy ? 1 : -1) * TP_R * risk, i };
      const stopped = buy ? bar.low <= order.stop : bar.high + cost.spread >= order.stop;
      if (stopped) return done(pos, order.stop + (buy ? -cost.slippage : cost.slippage), 'stop', 0, i);
      continue;
    }
    const slHit = buy ? bar.low <= order.stop : bar.high + cost.spread >= order.stop;
    const tpHit = buy ? bar.high >= pos.tp : bar.low + cost.spread <= pos.tp;
    if (slHit) return done(pos, order.stop + (buy ? -cost.slippage : cost.slippage), 'stop', mfe, i);
    if (tpHit) return done(pos, pos.tp, 'target', Math.max(mfe, TP_R), i);
    mfe = Math.max(mfe, ((buy ? bar.high - pos.fill : pos.fill - (bar.low + cost.spread))) / pos.risk);
    if (i - pos.i >= MAX_HOLD) return done(pos, buy ? bar.close : bar.close + cost.spread, 'timeout', mfe, i);
  }
  return { filled: false, why: 'end' };
  function done(p, exit, reason, m, i) {
    const gross = buy ? exit - p.fill : p.fill - exit;
    return { filled: true, reason, r: (gross - cost.commission) / p.risk, mfeR: m, bars: i - p.i, riskPrice: p.risk };
  }
}

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Wilson 95% interval for a win rate.
function wilson(w, n) { if (!n) return [0, 0]; const z = 1.96, p = w / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [(c - m) / d, (c + m) / d]; }

function run(symbol, bars, cost, candidates, opts = {}) {
  const geoC = candidates.filter(c => c.geo).sort((a, b) => a.geo.i - b.geo.i);
  const seen = new Set(), rows = [], rand = rng(12345), controls = { random: [], inverse: [] };
  const warm = opts.warmup || 1600;
  for (const c of geoC) {
    const g = c.geo, key = g.oppId + ':' + c.direction; if (seen.has(key)) continue; seen.add(key);
    const direction = c.id.split(':')[1] || c.direction;
    const res = simulate(bars, g.i, { direction, entry: g.entry, stop: g.stop }, cost, 'limit');
    const stages = new Set(c.stages);
    const outcome = stages.has('qualified') ? 'qualified (signal)' : stages.has('rr_ok') ? 'rejected after RR check (net RR, grade, missing)' : stages.has('too_far') ? 'rejected: too_far' : stages.has('stop_too_wide') ? 'rejected: stop_too_wide' : stages.has('rr_too_low') ? 'rejected: rr_too_low' : (stages.has('stop_not_valid') || stages.has('price_ran_away') || stages.has('no_target')) ? 'rejected: other geometry' : 'other';
    // Same candidate, same stop, but entered at market at the next open instead of waiting for the limit price.
    const mkt = simulate(bars, g.i, { direction, entry: 0, stop: g.stop }, cost, 'market');
    rows.push({ mkt, symbol, id: c.id, category: c.category || c.id.split(':')[0], direction, confirmType: g.confirmType, rejOnly: g.confirmType === 'rejection', location: g.location, regime: g.regime?.trend, vol: g.regime?.vol, outcome, t: g.t, ...res });
    // Controls use the same stop distance (in price) as the candidate.
    const dist = Math.abs(g.entry - g.stop), buy = direction === 'BUY';
    const inv = simulate(bars, g.i, { direction: buy ? 'SELL' : 'BUY', entry: 0, stop: buy ? g.price + dist : g.price - dist }, cost, 'market');
    if (inv.filled) controls.inverse.push({ ...inv, symbol, direction: buy ? 'SELL' : 'BUY', category: rows.at(-1).category });
    for (let k = 0; k < 4; k++) {
      const j = warm + Math.floor(rand() * (bars.length - warm - MAX_HOLD - 5)); const px = bars[j].close;
      const r = simulate(bars, j, { direction, entry: 0, stop: buy ? px - dist : px + dist }, cost, 'market');
      if (r.filled) controls.random.push({ ...r, symbol, direction, category: rows.at(-1).category });
    }
  }
  return { rows, controls };
}

const f2 = v => Math.round(v * 100) / 100;
function line(rs) {
  const filled = rs.filter(r => r.filled); const n = filled.length; if (!n) return '0 filled';
  const w = filled.filter(r => r.r > 0).length, avg = filled.reduce((s, r) => s + r.r, 0) / n, [lo, hi] = wilson(w, n);
  const reach = x => Math.round(filled.filter(r => r.mfeR >= x).length / n * 100);
  return `${n}${n < 30 ? '⚠' : ''} (of ${rs.length} orders) / ${Math.round(w / n * 100)}% (95% ${Math.round(lo * 100)}-${Math.round(hi * 100)}) / ${f2(avg)} / ${f2(avg * n)} / ${reach(1)}% / ${Math.round(filled.filter(r => r.reason === 'stop' && r.bars <= 2).length / n * 100)}%`;
}
const COLS = 'filled / win% (95% range) / avg R / net R / reached 1R / stopped in 2 bars';

function markdown(all) {
  const rows = all.flatMap(a => a.rows), L = [];
  L.push('### Candidate outcome study (hypothetical stand-alone trades; fixed 2R target; no guards or busy rule; one per order block)', '',
    `Columns: ${COLS}. Break-even at 2R is a **33%** win rate before costs; with costs a little more. ⚠ = under 30. Each row is a separate group, so rows overlap (a trade appears under its category, direction and so on). Several candidates close in time are not independent, so the real uncertainty is wider than the ranges shown.`, '');
  const table = (title, keyFn, order) => {
    L.push(`**${title}**`, '', '| Group | ' + COLS + ' |', '|---|---|');
    const keys = [...new Set(rows.map(keyFn))].sort(order); for (const k of keys) L.push(`| ${k} | ${line(rows.filter(r => keyFn(r) === k))} |`); L.push('');
  };
  const mrows = rows.filter(r => r.mkt).map(r => ({ ...r.mkt, category: r.category, confirmType: r.confirmType, limitFilled: r.filled }));
  L.push('| Group | ' + COLS + ' |', '|---|---|', `| ALL candidates that reached geometry | ${line(rows)} |`, `| controls: random time, same direction and stop size | ${line(all.flatMap(a => a.controls.random))} |`, `| controls: opposite direction at signal time, same stop size | ${line(all.flatMap(a => a.controls.inverse))} |`, '');
  const mt = (title, keyFn) => { L.push(`**${title}**`, '', '| Group | ' + COLS + ' |', '|---|---|'); for (const k of [...new Set(mrows.map(keyFn))].sort()) L.push(`| ${k} | ${line(mrows.filter(r => keyFn(r) === k))} |`); L.push(''); };
  L.push('**Does waiting for the limit price hurt? The same candidates (same stop, 2R target) entered at market at the next open**', '', '| Group | ' + COLS + ' |', '|---|---|', `| market entry, all candidates | ${line(mrows)} |`, `| market entry, candidates whose limit order DID fill | ${line(mrows.filter(r => r.limitFilled))} |`, `| market entry, candidates whose limit order NEVER filled | ${line(mrows.filter(r => !r.limitFilled))} |`, '');
  // Drift check: a market that mostly rose makes BUYs look better than SELLs for ANY entry rule. The random-time control
  // has the same direction mix as the candidates, so compare each row with its control.
  const rnd = all.flatMap(a => a.controls.random);
  L.push('**Drift check: Ren candidates against random-time entries in the same direction and pair**', '', '| Group | Ren candidates | random-time control | market entry at the signal |', '|---|---|---|---|');
  for (const [name, f] of [['BUY', r => r.direction === 'BUY'], ['SELL', r => r.direction === 'SELL'], ...[...new Set(rows.map(r => r.symbol))].flatMap(sy => [[`${sy} BUY`, r => r.symbol === sy && r.direction === 'BUY'], [`${sy} SELL`, r => r.symbol === sy && r.direction === 'SELL']])])
    L.push(`| ${name} | ${line(rows.filter(f))} | ${line(rnd.filter(f))} | ${line(rows.filter(f).map(r => r.mkt).filter(Boolean))} |`);
  L.push('');
  mt('Market entry by confirmation', r => r.confirmType); mt('Market entry by category', r => r.category);
  table('By what Ren did with it', r => r.outcome, (a, b) => a.localeCompare(b));
  table('By pair', r => r.symbol, (a, b) => a.localeCompare(b));
  table('By category', r => r.category, (a, b) => a.localeCompare(b));
  table('By confirmation', r => r.confirmType, (a, b) => a.localeCompare(b));
  table('By direction', r => r.direction, (a, b) => a.localeCompare(b));
  table('By direction and category', r => `${r.category} ${r.direction}`, (a, b) => a.localeCompare(b));
  table('By 4h location', r => r.location || '-', (a, b) => a.localeCompare(b));
  table('By trend regime', r => r.regime || '-', (a, b) => a.localeCompare(b));
  table('By confirmation and category', r => `${r.category} / ${r.confirmType}`, (a, b) => a.localeCompare(b));
  return L.join('\n');
}
module.exports = { run, simulate, markdown, wilson, TP_R };
