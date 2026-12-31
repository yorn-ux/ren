// The playbook's daily limits and stop rules, enforced on the server. Ren has no broker connection and
// never sees the account, so "executed" means a setup you approved, and losses are counted as
// R multiplied by the risk percentage recorded on each trade.
const db = require('./db');
const { CONFIG } = require('./smcConfig');
const { TRACKED } = require('./strategyMarkers');

const RULES = { ...CONFIG.risk, minRR: CONFIG.minRR };
const EXECUTED = ['approved', 'open', 'hit_tp', 'hit_sl'];

const NAIROBI_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' });
const dayOf = ms => NAIROBI_DAY.format(new Date(ms));
const weekOf = ms => Math.floor((Date.parse(`${dayOf(ms)}T00:00:00Z`) / 86400000 + 3) / 7); // Monday to Sunday
const ms = ts => new Date(String(ts).replace(' ', 'T') + (String(ts).endsWith('Z') ? '' : 'Z')).getTime();
const resultR = t => (t.result_r != null ? Number(t.result_r) : t.status === 'hit_sl' ? -1 : Math.abs(t.take_profit - t.entry) / (Math.abs(t.entry - t.stop_loss) || 1));
const riskOf = t => { try { return Number(JSON.parse(t.context || '{}').riskPct) || RULES.defaultRiskPct; } catch (e) { return RULES.defaultRiskPct; } };
const round = (n, p = 2) => Math.round(n * 10 ** p) / 10 ** p;

async function state(uid, now = Date.now(), q = db) {
  const today = dayOf(now), week = weekOf(now);
  const recent = await q.all(`SELECT * FROM trades WHERE user_id = ? AND ${TRACKED} ORDER BY id DESC LIMIT 300`, uid);
  const suggestedToday = recent.filter(t => dayOf(ms(t.created_at)) === today).length;
  const executed = recent.filter(t => EXECUTED.includes(t.status) && dayOf(ms(t.opened_at || t.created_at)) === today);
  const bySymbol = {};
  for (const t of executed) bySymbol[t.symbol] = (bySymbol[t.symbol] || 0) + 1;

  const closed = recent.filter(t => t.status === 'hit_tp' || t.status === 'hit_sl')
    .map(t => ({ ...t, at: ms(t.closed_at || t.created_at) })).sort((a, b) => b.at - a.at || b.id - a.id);
  const todays = closed.filter(t => dayOf(t.at) === today);
  const pct = list => list.reduce((a, t) => a + resultR(t) * riskOf(t), 0);
  let streak = 0;
  for (const t of todays) { if (t.status !== 'hit_sl') break; streak++; }
  const todayPct = round(pct(todays)), weekPct = round(pct(closed.filter(t => weekOf(t.at) === week)));

  return {
    suggestedToday, executedToday: executed.length, bySymbol,
    todaysR: round(todays.reduce((a, t) => a + resultR(t), 0), 1), todayPct, weekPct,
    losingStreak: streak,
    paused: streak >= RULES.maxConsecutiveLosses || todayPct <= -RULES.maxDailyLossPct || weekPct <= -RULES.maxWeeklyLossPct,
  };
}

// Why nothing more may be traded right now, or null.
function stopReason(s) {
  if (s.losingStreak >= RULES.maxConsecutiveLosses) return `${s.losingStreak} losses in a row today. No more trades until tomorrow.`;
  if (s.todayPct <= -RULES.maxDailyLossPct) return `Daily loss limit reached (${s.todayPct}% today, limit ${RULES.maxDailyLossPct}%). No more trades today.`;
  if (s.weekPct <= -RULES.maxWeeklyLossPct) return `Weekly drawdown limit reached (${s.weekPct}% this week, limit ${RULES.maxWeeklyLossPct}%). No more trades this week.`;
  if (s.executedToday >= RULES.maxTotalPerDay) return `${s.executedToday} trades taken today, the daily maximum.`;
  return null;
}

// The limit for one market. Pass a symbol to check it.
function symbolReason(s, symbol, name = symbol) {
  return (s.bySymbol[symbol] || 0) >= RULES.maxPerSymbolPerDay ? `${name} has had ${s.bySymbol[symbol]} trades today, the maximum for one market.` : null;
}

// Returns a message when Ren must not suggest anything new, otherwise null.
async function checkRiskGuards(uid, now = Date.now(), symbol = null) {
  const s = await state(uid, now);
  return stopReason(s) || (symbol ? symbolReason(s, symbol) : null)
    || (s.suggestedToday >= RULES.maxSuggestionsPerDay ? `I have already suggested ${s.suggestedToday} setups today, the daily maximum.` : null);
}

module.exports = { RULES, state, stopReason, symbolReason, checkRiskGuards };
