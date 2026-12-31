// The playbook's daily market report (section 18), built only from what Ren recorded and today's calendar.
const db = require('./db');
const calendar = require('./calendar');
const watchlist = require('./watchlist');
const { RULES, state } = require('./guards');
const { TRACKED } = require('./strategyMarkers');

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' });
const dayOf = v => DAY.format(typeof v === 'number' ? new Date(v) : new Date(String(v).replace(' ', 'T') + 'Z'));
const rOf = t => (t.result_r != null ? Number(t.result_r) : t.status === 'hit_sl' ? -1 : Math.abs(t.take_profit - t.entry) / (Math.abs(t.entry - t.stop_loss) || 1));
const ctxOf = v => { try { return JSON.parse(v || '{}'); } catch (e) { return {}; } };
const signed = n => `${n > 0 ? '+' : ''}${n.toFixed(1)}R`;

async function buildDailyReport(uid, now = Date.now()) {
  const today = dayOf(now);
  const trades = await db.all(`SELECT * FROM trades WHERE user_id = ? AND ${TRACKED} ORDER BY id DESC LIMIT 200`, uid);
  const decisions = await db.all('SELECT * FROM decisions ORDER BY id DESC LIMIT 300');
  const limits = await state(uid, now);
  const lines = ['REN DAILY MARKET REPORT', `Date: ${today} (Nairobi)`];
  let all = [], setups = 0, taken = 0;

  for (const asset of watchlist) {
    const made = trades.filter(t => t.symbol === asset.symbol && dayOf(t.created_at) === today);
    const executed = trades.filter(t => t.symbol === asset.symbol && ['approved', 'open', 'hit_tp', 'hit_sl'].includes(t.status) && dayOf(t.opened_at || t.created_at) === today);
    const closed = trades.filter(t => t.symbol === asset.symbol && ['hit_tp', 'hit_sl'].includes(t.status) && dayOf(t.closed_at || t.created_at) === today);
    const notes = decisions.filter(d => d.symbol === asset.symbol && dayOf(d.created_at) === today);
    const latest = notes.length ? ctxOf(notes.find(d => ctxOf(d.context).bias)?.context) : {};
    const swept = [...new Set(notes.map(d => ctxOf(d.context).liquidityTaken).filter(Boolean))];
    all = all.concat(closed); setups += made.length; taken += executed.length;
    lines.push('', asset.symbol === 'US100' ? 'NASDAQ (USTEC)' : 'GOLD (XAUUSD)',
      `- Market bias: ${latest.bias ? `D1 ${latest.bias.d1}, H4 ${latest.bias.h4}, H1 ${latest.bias.h1}` : 'no analysis recorded today'}`,
      `- Liquidity taken: ${swept.length ? swept.slice(0, 4).join('; ') : 'none recorded'}`,
      `- Setups identified: ${made.length}`,
      `- Trades executed (approved): ${executed.length}`,
      `- Winning: ${closed.filter(t => t.status === 'hit_tp').length}   Losing: ${closed.filter(t => t.status === 'hit_sl').length}`,
      `- Net: ${signed(closed.reduce((a, t) => a + rOf(t), 0))}`,
      `- Main observation: ${notes[0]?.reason || 'No scan reached a decision today.'}`);
  }

  const wins = all.filter(t => t.status === 'hit_tp').length;
  let run = 0, peak = 0, drawdown = 0;
  for (const t of [...all].sort((a, b) => String(a.closed_at).localeCompare(String(b.closed_at)))) { run += rOf(t); peak = Math.max(peak, run); drawdown = Math.max(drawdown, peak - run); }
  const violations = [
    limits.executedToday > RULES.maxTotalPerDay && 'daily trade maximum exceeded',
    ...Object.entries(limits.bySymbol).filter(([, n]) => n > RULES.maxPerSymbolPerDay).map(([s]) => `${s} maximum exceeded`),
  ].filter(Boolean);
  lines.push('', 'DAILY PERFORMANCE',
    `- Total trades: ${taken} (maximum ${RULES.maxTotalPerDay}), setups suggested: ${setups}`,
    `- Wins: ${wins}   Losses: ${all.length - wins}   Win rate: ${all.length ? `${Math.round(wins / all.length * 100)}%` : 'no closed trades'}`,
    `- Net: ${signed(all.reduce((a, t) => a + rOf(t), 0))} (${limits.todayPct}% at your chosen risk)`,
    `- Daily drawdown: ${drawdown.toFixed(1)}R`,
    `- Risk-rule violations: ${violations.length ? violations.join(', ') : 'none recorded'}`);

  const cal = await calendar.getCalendar(now);
  const events = (cal.events || []).filter(e => e.impact === 'high' && e.ts > now && e.ts - now < 36 * 3600000);
  lines.push('', 'NEXT-DAY PREPARATION',
    `- Important events: ${!cal.available ? 'calendar unavailable, check it yourself' : events.length ? events.map(e => `${e.title} ${new Date(e.ts).toLocaleTimeString('en-GB', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit' })}`).join('; ') : 'no high-impact USD event listed in the next 36 hours'}`,
    '- Key levels and bias: see each market above; they are rechecked at the next scan.');
  return lines.join('\n');
}

module.exports = { buildDailyReport };
