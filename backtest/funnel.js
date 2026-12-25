// Candidate funnel: how far each UNIQUE candidate got, per pair and category.
// A candidate is one H1 identity (an H1 sweep at a level, or an H1 momentum impulse candle). The engine is evaluated on every
// M15 bar, so one candidate is seen many times; here it is counted once, at the furthest stage it ever reached.
// Global momentum gates (h4_structure, h4_momentum, opposing_zone) act before any impulse is looked at, so they are
// reported separately as unique H1 hours blocked, not as candidates.

// Order of stages. The higher the rank, the further the candidate got. Names match the events recorded by strategies.js.
const RANK = {};
[
  // H1 stage. Sweep candidates and momentum impulses never mix (the id says which), so their stage names share one list.
  'sweep', 'impulse',
  'breakout', 'not_meaningful', 'no_displacement', 'no_shift', 'no_ob',                       // sweep checks
  'no_meaningful_swing', 'break_not_this_impulse', 'no_structure_break', 'no_pullback', 'no_order_block', 'no_structural_origin',
  'structure_invalidated', 'ob_failed', 'no_leg', 'extended', 'no_pullback_after_extreme', 'pullback_too_shallow', 'pullback_too_deep',
  'uncontrolled_pullback', 'choppy',                                                          // momentum checks
  'story',
  // M15 stage (all categories), in the order the engine applies the checks
  'no_h4_zone', 'not_retraced', 'order_block_failed', 'no_confirmation', 'confirmed', 'geometry', 'too_far', 'stop_not_valid', 'stop_too_wide',
  'price_ran_away', 'no_target', 'rr_too_low', 'rr_ok', 'net_rr_too_low', 'shallow_needs_bos', 'score_too_low', 'too_much_missing', 'qualified',
].forEach((s, i) => { RANK[s] = i + 1; });
const MILESTONES = [['story', 'H1 story complete'], ['not_retraced', 'reached the M15 retrace check'], ['confirmed', 'M15 confirmation'], ['rr_ok', 'stop, target and RR ok'], ['qualified', 'qualified (a signal)']];

const rankOf = stage => RANK[stage] ?? 0;

// The terminal reason: the stage with the highest rank that the candidate ever saw. A rejection outranks the progress markers
// (story, confirmed, rr_ok) that precede it, so those only end up as the terminal when nothing later was recorded.
function terminal(c) {
  let best = null, bestRank = -1;
  for (const st of c.stages) { const r = rankOf(st); if (r > bestRank) { bestRank = r; best = st; } }
  if (best === 'story') return c.category ? 'story_no_m15_evaluation' : 'story_not_used (wrong side of the 4h range, or no category)';
  if (best === 'impulse') return 'impulse_no_later_check';
  if (best === 'sweep') return 'sweep_no_later_check';
  return best;
}

function summarize(symbol, fun, trades, skipped) {
  const out = { symbol, evaluations: fun.evaluations, h1HoursEvaluated: fun.h1Hours, categories: {}, gates: {}, opportunities: {}, definition: 'unique H1 candidates, counted once at the furthest stage reached' };
  for (const c of fun.candidates) {
    const momentum = c.id.startsWith('momentum:');
    const cat = c.category || (momentum ? 'momentum' : 'sweep (no category: rejected at H1 or wrong side)');
    const g = out.categories[cat] ||= { unique: 0, byDirection: {}, terminal: {}, reached: {} };
    g.unique++; const dir = c.id.split(':')[1]; g.byDirection[dir] = (g.byDirection[dir] || 0) + 1;
    const t = terminal(c); g.terminal[t] = (g.terminal[t] || 0) + 1;
    const top = Math.max(...c.stages.map(rankOf));
    for (const [stage] of MILESTONES) if (top >= RANK[stage]) g.reached[stage] = (g.reached[stage] || 0) + 1;
    if (momentum) { g.reached.impulse = (g.reached.impulse || 0) + 1; }
  }
  for (const gt of fun.gates) { const k = `${gt.id.split(':')[1]} ${gt.lastStage}`; out.gates[k] = (out.gates[k] || 0) + 1; }
  // Opportunities (qualified signals): unique by opportunityId.
  const filledIds = new Set(trades.map(t => t.opportunityId));
  const op = { uniqueQualified: 0, traded: 0, filled: 0, orderedNotFilled: 0, neverTradable: 0, blockedReasons: {}, byCategory: {} };
  for (const o of fun.opportunities) {
    op.uniqueQualified++;
    const bc = op.byCategory[o.category] ||= { unique: 0, filled: 0, neverTradable: 0 };
    bc.unique++;
    if (o.traded) { op.traded++; if (filledIds.has(o.id)) { op.filled++; bc.filled++; } else op.orderedNotFilled++; }
    else { op.neverTradable++; bc.neverTradable++; const key = Object.keys(o.blocked).sort().join('+') || 'duplicate_only'; op.blockedReasons[key] = (op.blockedReasons[key] || 0) + 1; }
  }
  out.opportunities = op;
  out.skippedPerEvaluation = skipped;
  return out;
}

function pct(n, d) { return d ? `${Math.round(n / d * 1000) / 10}%` : '-'; }

function markdown(sum) {
  const L = [`#### ${sum.symbol} — ${sum.h1HoursEvaluated} H1 hours evaluated (${sum.evaluations} M15 evaluations; one candidate is seen many times, here counted once)`, ''];
  for (const [cat, g] of Object.entries(sum.categories)) {
    L.push(`**${cat}** — ${g.unique} unique candidates (${Object.entries(g.byDirection).map(([d, n]) => `${d} ${n}`).join(', ')})`, '');
    L.push('| Where it ended | Candidates | Share |', '|---|---:|---:|');
    for (const [t, n] of Object.entries(g.terminal).sort((a, b) => b[1] - a[1])) L.push(`| ${t} | ${n} | ${pct(n, g.unique)} |`);
    L.push('', 'Reached: ' + [g.reached.impulse != null && `impulse ${g.reached.impulse}`, ...MILESTONES.map(([s, label]) => `${label} ${g.reached[s] || 0}`)].filter(Boolean).join(' → '), '');
  }
  if (Object.keys(sum.gates).length) {
    L.push('Momentum global gates (unique H1 hours, before any impulse is considered):', '');
    for (const [k, n] of Object.entries(sum.gates).sort((a, b) => b[1] - a[1])) L.push(`- ${k}: ${n} hours (${pct(n, sum.h1HoursEvaluated)} of evaluated hours)`);
    L.push('');
  }
  const o = sum.opportunities;
  L.push(`Qualified signals (unique opportunities): **${o.uniqueQualified}** → ordered ${o.traded}, filled ${o.filled}, ordered but never filled ${o.orderedNotFilled}, never tradable ${o.neverTradable}${Object.keys(o.blockedReasons).length ? ' (' + Object.entries(o.blockedReasons).map(([k, n]) => `${k}: ${n}`).join(', ') + ')' : ''}.`, '');
  return L.join('\n');
}

module.exports = { summarize, markdown, terminal, RANK };
