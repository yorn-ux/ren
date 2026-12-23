// Risk rules from the playbook. They limit how many setups Ren suggests; they never size a position
// (Ren never sees the account balance or the broker's contract specs).
const db = require('./db');

const RULES = {
  maxSuggestionsPerDay: 3,   // new setups Ren will suggest per Nairobi day
  dailyLossR: -2,            // stop suggesting once today's closed trades total this many R or worse
  consecutiveLosses: 3,      // pause for 24 hours after this many losing trades in a row
  minRR: 2,                  // reward to risk, never lower
  maxOpenTrades: 2,          // approved or live trades at once (never two on the same pair, so no hedging)
};

const NAIROBI_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' });
const dayOf = ms => NAIROBI_DAY.format(new Date(ms));
const ms = ts => new Date(String(ts).replace(' ', 'T') + (String(ts).endsWith('Z') ? '' : 'Z')).getTime();
const resultR = t => (t.status === 'hit_sl' ? -1 : Math.abs(t.take_profit - t.entry) / (Math.abs(t.entry - t.stop_loss) || 1));

async function state(uid, now = Date.now()) {
  const today = dayOf(now);
  const created = await db.all("SELECT created_at FROM trades WHERE user_id = ? AND context LIKE '%\"strategy\":\"playbook-v%' ORDER BY id DESC LIMIT 40", uid);
  const suggestedToday = created.filter(t => dayOf(ms(t.created_at)) === today).length;
  const closed = await db.all("SELECT * FROM trades WHERE user_id = ? AND status IN ('hit_tp', 'hit_sl') ORDER BY COALESCE(closed_at, created_at) DESC LIMIT 20", uid);
  const todaysR = closed.filter(t => dayOf(ms(t.closed_at || t.created_at)) === today).reduce((a, t) => a + resultR(t), 0);
  const streak = [];
  for (const t of closed) { if (t.status === 'hit_sl') streak.push(t); else break; }
  const lastLoss = streak[0] ? ms(streak[0].closed_at || streak[0].created_at) : 0;
  const paused = streak.length >= RULES.consecutiveLosses && now - lastLoss < 24 * 3600000;
  return { suggestedToday, todaysR: Math.round(todaysR * 10) / 10, losingStreak: streak.length, paused };
}

// Returns a message when Ren must not suggest anything new, otherwise null.
async function checkRiskGuards(uid, now = Date.now()) {
  const s = await state(uid, now);
  if (s.paused) return `I am pausing new setups: your last ${s.losingStreak} closed trades were losses. A pause after ${RULES.consecutiveLosses} in a row protects you from forcing trades. I resume 24 hours after the last loss.`;
  if (s.todaysR <= RULES.dailyLossR) return `Daily loss limit reached (${s.todaysR}R today, limit ${RULES.dailyLossR}R). No more setups today.`;
  if (s.suggestedToday >= RULES.maxSuggestionsPerDay) return `I have already suggested ${s.suggestedToday} setups today, the daily maximum. Fewer, better trades.`;
  return null;
}

module.exports = { RULES, state, checkRiskGuards };
