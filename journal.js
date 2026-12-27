// The journal page: every closed playbook trade in a window, with R results, an equity curve and
// win rates by strategy. Small samples are labelled as such.
const db = require('./db');
const { gradeSuggestions } = require('./gradeReview');

const MARKER = '"strategy":"playbook-v'; // any playbook version
const MIN_SAMPLE = 10;

const ctxOf = t => { try { return JSON.parse(t.context || '{}'); } catch (e) { return {}; } };
const plannedR = t => { const risk = Math.abs(t.entry - t.stop_loss); return risk ? Math.abs(t.take_profit - t.entry) / risk : 0; };
const resultR = t => (t.status === 'hit_sl' ? -1 : Math.round(plannedR(t) * 10) / 10);
const round1 = n => Math.round(n * 10) / 10;

const LABELS = { liq_sweep_ssl: 'sweep', liq_sweep_bsl: 'sweep', sd_zone_fresh: 'S/D', sd_zone_tested: 'S/D', sd_zone_failed: 'S/D', bos_15m: 'BOS', trendline: 'trendline', rejection: 'rejection', h1_sweep: 'sweep', displacement: 'displacement', bos_h1: 'BOS', choch: 'CHOCH', ifvg: 'iFVG', ob: 'OB', fvg: 'FVG', h4_zone: '4h zone' };
const chips = c => [...new Set((c.tags || []).map(t => LABELS[t]).filter(Boolean))];

// Each group answers one question: did trades with this feature win more often?
const GROUPS = [
  ['A+ (every confirmation)', c => c.grade === 'A+'],
  ['B (fewer extras, or no sweep)', c => c.grade === 'B'],
  ['C (two things missing, low confidence)', c => c.grade === 'C'],
  ['With 15m break of structure', c => (c.tags || []).includes('bos_15m')],
  ['With rejection candle', c => (c.tags || []).includes('rejection')],
  ['Continuation with a sweep', c => (c.tags || []).includes('continuation')],
  ['Momentum, no sweep (unproven)', c => (c.tags || []).includes('momentum')],
  ['1h bias (4h unclear)', c => (c.tags || []).includes('bias_1h')],
  ['Entry involved an iFVG', c => (c.tags || []).includes('ifvg')],
  ['Reversal (unproven)', c => (c.tags || []).includes('reversal')],
  ['With fair value gap', c => (c.tags || []).includes('fvg')],
  ['At a 4h zone', c => (c.tags || []).includes('h4_zone')],
  ['With trendline', c => (c.tags || []).includes('trendline')],
  ['Failed zone flip', c => (c.tags || []).includes('sd_zone_failed')],
  ['Fresh zone (old rules)', c => (c.tags || []).includes('sd_zone_fresh')],
];

async function journal(uid, days = 30) {
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const rows = (await db.all(
    "SELECT * FROM trades WHERE user_id = ? AND status IN ('hit_tp', 'hit_sl') AND context LIKE ? AND COALESCE(closed_at, created_at) >= ? ORDER BY COALESCE(closed_at, created_at) ASC, id ASC",
    uid, `%${MARKER}%`, since)).map(t => ({ ...t, c: ctxOf(t), r: resultR(t) }));

  const total = rows.length, wins = rows.filter(t => t.status === 'hit_tp').length;
  const net = rows.reduce((a, t) => a + t.r, 0);
  let run = 0;
  const equity = rows.map(t => { run += t.r; return round1(run); });

  const byStrategy = GROUPS.map(([name, test]) => {
    const list = rows.filter(t => test(t.c));
    const w = list.filter(t => t.status === 'hit_tp').length;
    return { name, total: list.length, winRate: list.length ? Math.round((w / list.length) * 100) : null };
  }).filter(g => g.total > 0);

  // Separate results per category, pair and grade, so one category's record is never mixed into another's.
  const catOf = c => c.category || (['momentum', 'reversal', 'continuation'].find(x => (c.tags || []).includes(x))) || 'earlier rules';
  const bucket = new Map();
  for (const t of rows) {
    for (const key of [[catOf(t.c), 'all pairs', 'all grades'], [catOf(t.c), t.symbol, 'all grades'], [catOf(t.c), t.symbol, t.c.grade || 'n/a']]) {
      const k = key.join('|');
      if (!bucket.has(k)) bucket.set(k, { category: key[0], pair: key[1], grade: key[2], total: 0, wins: 0, netR: 0 });
      const b = bucket.get(k); b.total++; if (t.status === 'hit_tp') b.wins++; b.netR += t.r;
    }
  }
  const breakdown = [...bucket.values()].map(b => ({ ...b, netR: round1(b.netR), avgR: round1(b.netR / b.total), winRate: Math.round((b.wins / b.total) * 100), smallSample: b.total < MIN_SAMPLE }))
    .sort((x, y) => x.category.localeCompare(y.category) || x.pair.localeCompare(y.pair) || x.grade.localeCompare(y.grade));

  const a = byStrategy.find(g => g.name.startsWith('A+')), b = byStrategy.find(g => g.name.startsWith('B'));
  let review;
  if (!total) review = 'No closed trades in this window yet. Judge strategies after 30 to 50 trades, not before.';
  else if (total < MIN_SAMPLE) review = `Only ${total} closed trade${total === 1 ? '' : 's'}. I will not call anything a pattern before ${MIN_SAMPLE}, and a real judgement needs 30 to 50.`;
  else if (a && b && a.total >= 5 && b.total >= 5 && a.winRate !== b.winRate) review = `A+ setups won ${a.winRate}% (${a.total} trades) against ${b.winRate}% for B setups (${b.total} trades). ${a.winRate > b.winRate ? 'Consider skipping B setups until the sample is larger.' : 'The extra confirmations are not helping yet.'}`;
  else review = 'No group differs clearly from the rest yet. Keep collecting trades.';

  const suggestions = gradeSuggestions(rows.map(t => ({ category: catOf(t.c), grade: t.c.grade, r: t.r })));
  if (suggestions.length) review = suggestions.map(s => s.message).join('\n') + '\n' + review;

  return {
    days, total, wins, winRate: total ? Math.round((wins / total) * 100) : null,
    avgRR: total ? round1(rows.reduce((x, t) => x + plannedR(t), 0) / total) : null,
    netR: round1(net), equity, byStrategy, breakdown, suggestions, review,
    recent: rows.slice(-8).reverse().map(t => ({ id: t.id, at: t.closed_at || t.created_at, name: t.name, symbol: t.symbol, direction: t.direction, chips: chips(t.c), r: t.r })),
  };
}

module.exports = { journal, resultR, plannedR };
