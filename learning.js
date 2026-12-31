// Ren learns from its own record. It reads every closed setup, groups the
// results, and reports what the numbers show. It never changes the strategy
// by itself: the rules are Yorn's, and small samples prove nothing.
const db = require('./db');
const { gradeSuggestions } = require('./gradeReview');
const { resultR } = require('./journal');
const { reviewSummary } = require('./tradeReview');
const { TRACKED } = require('./strategyMarkers');
const donchian = require('./donchianLive');

const MIN_SAMPLE = 10; // fewer closed trades than this in a group is just noise

function parse(trade) {
  let confirmations = [];
  try { confirmations = JSON.parse(trade.context || '{}').confirmations || []; } catch (e) {}
  let grade = 'unknown';
  try { grade = JSON.parse(trade.context || '{}').grade || 'unknown'; } catch (e) {}
  const zoneText = confirmations.find(c => /zone/i.test(c)) || '';
  const zone = /demand/i.test(zoneText) ? 'demand' : /supply/i.test(zoneText) ? 'supply' : 'unknown';
  const kind = /failed/i.test(zoneText) ? 'failed' : /respected/i.test(zoneText) ? 'respected' : 'unknown';
  const hour = new Date(trade.created_at.replace(' ', 'T') + 'Z').getUTCHours();
  const session = hour < 7 ? 'Asia' : hour < 12 ? 'London' : hour < 21 ? 'New York' : 'late';
  let category = 'earlier rules';
  try { const t = JSON.parse(trade.context || '{}').tags || []; category = t.includes('momentum') ? 'momentum' : t.includes('reversal') ? 'reversal' : t.includes('continuation') ? 'continuation' : category; } catch (e) {}
  return { zone: `${zone} zone ${kind}`, session, grade, category, categoryPair: `${category} / ${trade.name}` };
}

// Win = the planned reward of that trade, loss = -1R.
const rOf = resultR;

function summarize(trades) {
  const wins = trades.filter(t => t.status === 'hit_tp').length;
  const r = trades.reduce((sum, t) => sum + rOf(t), 0);
  return { total: trades.length, wins, losses: trades.length - wins, winRate: Math.round((wins / trades.length) * 100), averageR: Number((r / trades.length).toFixed(2)) };
}

function group(trades, keyOf) {
  const map = new Map();
  for (const t of trades) {
    const key = keyOf(t);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
  return [...map].map(([name, list]) => ({ name, ...summarize(list) })).sort((a, b) => b.total - a.total);
}

async function reviewPerformance(uid) {
  const closed = (await db.all(`SELECT * FROM trades WHERE user_id = ? AND status IN ('hit_tp', 'hit_sl') AND ${TRACKED}`, uid))
    .map(t => ({ ...t, ...parse(t) }));
  const decisions = await db.all(`SELECT status, name FROM trades WHERE user_id = ? AND status IN ('rejected', 'open', 'hit_tp', 'hit_sl', 'approved') AND ${TRACKED}`, uid);
  const rejected = decisions.filter(d => d.status === 'rejected').length;

  const out = {
    closedTrades: closed.length,
    yourDecisions: { approvedAndTaken: decisions.length - rejected, rejected },
    enoughToLearnFrom: closed.length >= MIN_SAMPLE,
    note: `Groups with fewer than ${MIN_SAMPLE} closed trades are noise, not lessons. The only rules Ren changes by herself are the Donchian rule set, as described under donchian.`,
  };
  out.everySuggestion = await reviewSummary(uid);
  out.donchian = await donchian.summary();
  if (!closed.length) return { ...out, message: 'No closed trades yet, so there is nothing to learn from.' };

  out.overall = summarize(closed);
  out.byMarket = group(closed, t => t.name);
  out.byDirection = group(closed, t => t.direction);
  out.byZone = group(closed, t => t.zone);
  out.bySession = group(closed, t => t.session);
  out.byRatio = group(closed, t => t.ratio);
  out.byGrade = group(closed, t => t.grade);
  out.byCategory = group(closed, t => t.category);
  out.byCategoryAndPair = group(closed, t => t.categoryPair);

  out.suggestions = gradeSuggestions(closed.map(t => ({ category: t.category, grade: t.grade, r: rOf(t) })));

  // A finding is only reported where a group is big enough and clearly differs from the rest.
  out.findings = [];
  if (out.enoughToLearnFrom) {
    for (const [label, groups] of [['market', out.byMarket], ['direction', out.byDirection], ['zone type', out.byZone], ['session', out.bySession], ['grade', out.byGrade], ['category', out.byCategory]]) {
      for (const g of groups) {
        if (g.total >= MIN_SAMPLE && Math.abs(g.averageR - out.overall.averageR) >= 0.5) {
          out.findings.push(`${g.name} (${label}): ${g.total} trades, ${g.winRate}% wins, ${g.averageR}R average, against ${out.overall.averageR}R overall.`);
        }
      }
    }
    if (!out.findings.length) out.findings.push('No group differs clearly from the overall result yet.');
  } else {
    out.findings.push(`Only ${closed.length} closed trades. I need at least ${MIN_SAMPLE} before I will call anything a pattern.`);
  }
  return out;
}

module.exports = { reviewPerformance };
