// Follows EVERY suggestion, approved or not, and records what price did: did it fill, did it hit the target or the
// stop, how far it went each way first, and what was true when it was suggested. Kept in its own table, so the
// clean-up of old trades does not delete the lessons. It describes; it never changes a rule.
const db = require('./db');
const { getCandles } = require('./indicators');
const { tradingCandles } = require('./marketHours');
const { candleOutcome } = require('./outcomes');
const { costsFor, resolve } = require('./strategyConfig');

const MARKER = '"strategy":"playbook-v';
const MIN_GROUP = 10;                 // fewer results than this in a group is noise
const MAX_AGE = 5 * 86400;            // stop following a filled trade with no result after this
const AFTER_STOP = 86400;             // after a stop, watch this long to see if the target came anyway
const TAKEN = ['approved', 'open', 'hit_tp', 'hit_sl'];
const epoch = s => Date.parse(String(s).replace(' ', 'T').replace(/Z?$/, 'Z')) / 1000;
const round = n => Math.round(n * 100) / 100;
const json = s => { try { return JSON.parse(s || '{}'); } catch (e) { return {}; } };

// Pure: a suggestion and the 5m candles since. Returns null while there is nothing to say yet.
function analyse(trade, candles, spread = 0) {
  const start = epoch(trade.created_at);
  if (!Number.isFinite(start) || !candles.length) return null;
  const now = candles.at(-1).time;
  if (candles[0].time > start + 1800) return { result: 'no_data', done: true };
  const buy = trade.direction === 'BUY', entry = +trade.entry, stop = +trade.stop_loss, target = +trade.take_profit;
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return { result: 'no_data', done: true };
  // The same fill, expiry and stop-first rules as the live tracker, counted from the moment of the suggestion.
  const hit = candleOutcome({ direction: trade.direction, entry, stop_loss: stop, take_profit: target, created_at: trade.created_at, context: trade.context }, candles, '', spread);
  if (hit && hit.outcome === 'expired') return { result: 'not_filled', ranToTarget: hit.hitPrice === target, done: true };

  const after = candles.filter(c => c.time >= start);
  const fill = after.findIndex(c => c.high >= entry && c.low + spread <= entry);
  if (!hit) return fill >= 0 && now - start > MAX_AGE ? { result: 'unresolved', done: true } : null;

  const exitAt = after.findIndex(c => c.time === hit.candle.time);
  const won = hit.outcome === 'hit_tp';
  const best = c => (buy ? c.high - entry : entry - (c.low + spread)) / risk;
  const worst = c => (buy ? entry - c.low : c.high + spread - entry) / risk;
  // On the fill candle, and on a losing exit candle, the order of high and low is unknown: no favourable move is counted.
  const mfe = Math.max(0, ...after.slice(fill + 1, won ? exitAt + 1 : exitAt).map(best));
  const mae = Math.max(0, ...after.slice(Math.max(fill, 0), won ? exitAt + 1 : exitAt).map(worst));
  const out = {
    result: won ? 'win' : 'loss', r: won ? round(Math.abs(target - entry) / risk) : -1,
    mfe: round(mfe), mae: round(Math.min(mae, 1)), minutes: Math.round((hit.candle.time - after[Math.max(fill, 0)].time) / 60), done: true,
  };
  if (!won) {
    const later = after.slice(exitAt + 1).filter(c => c.time <= hit.candle.time + AFTER_STOP);
    out.targetAfterStop = later.some(c => (buy ? c.high >= target : c.low + spread <= target));
    out.done = out.targetAfterStop || now >= hit.candle.time + AFTER_STOP;
  }
  return out;
}

// What the higher timeframes said when the trade was suggested.
function against(context, direction) {
  const want = direction === 'BUY' ? 'bullish' : 'bearish';
  return ['D1', 'H4', 'H1'].filter(tf => { const m = String(context.bias || '').match(new RegExp(`${tf} (\\w+)`)); return m && m[1] !== want; });
}

function explain(trade, a) {
  const c = json(trade.context);
  const head = `${trade.name} ${trade.direction}`;
  if (a.result === 'not_filled') return `${head} never filled${a.ranToTarget ? ': price went to the target without coming back to the entry' : ''}.`;
  if (a.result === 'unresolved') return `${head} filled but reached neither stop nor target in 5 days.`;
  const parts = [];
  if (a.result === 'win') parts.push(`${head} hit target (+${a.r}R) after ${a.minutes} minutes. It first went ${a.mae}R of the way to the stop.`);
  else if (a.mfe >= 1) parts.push(`${head} hit stop. It was ${a.mfe}R in profit first, then reversed.`);
  else if (a.mfe < 0.3) parts.push(`${head} hit stop. It went almost straight against the entry (best ${a.mfe}R).`);
  else parts.push(`${head} hit stop after moving ${a.mfe}R the right way.`);
  if (a.targetAfterStop) parts.push('Price then reached the target within 24 hours: the direction was right, the stop was swept.');
  const opposed = against(c, trade.direction);
  parts.push(opposed.length ? `${opposed.join(', ')} did not agree with the trade.` : 'D1, H4 and H1 agreed with the trade.');
  if (c.grade) parts.push(`Grade ${c.grade}${c.session ? `, ${c.session}` : ''}.`);
  return parts.join(' ');
}

// Called on every scan, before any clean-up. Returns the reviews that got their result this time.
async function updateReviews({ candlesFor = async s => tradingCandles(s, await getCandles(s, '5m', 2000)) } = {}) {
  const fresh = await db.all('SELECT * FROM trades WHERE context LIKE ? AND id NOT IN (SELECT trade_id FROM trade_reviews)', `%${MARKER}%`);
  for (const t of fresh) {
    await db.run('INSERT INTO trade_reviews (trade_id, user_id, symbol, snapshot, taken, done) VALUES (?, ?, ?, ?, ?, 0)',
      t.id, t.user_id, t.symbol, JSON.stringify({ symbol: t.symbol, name: t.name, direction: t.direction, entry: t.entry, stop_loss: t.stop_loss, take_profit: t.take_profit, created_at: t.created_at, context: t.context }),
      TAKEN.includes(t.status) ? 1 : 0);
  }
  await db.run(`UPDATE trade_reviews SET taken = 1 WHERE taken = 0 AND trade_id IN (SELECT id FROM trades WHERE status IN (${TAKEN.map(() => '?').join(',')}))`, ...TAKEN);

  const open = await db.all('SELECT * FROM trade_reviews WHERE done = 0');
  const cache = new Map(), resolved = [];
  for (const row of open) {
    try {
      const trade = json(row.snapshot);
      if (!cache.has(row.symbol)) cache.set(row.symbol, await candlesFor(row.symbol));
      const a = analyse(trade, cache.get(row.symbol), costsFor(resolve(), row.symbol).spread);
      if (!a) continue;
      const lesson = a.result === 'no_data' ? null : explain(trade, a);
      await db.run('UPDATE trade_reviews SET result = ?, r = ?, detail = ?, done = ? WHERE trade_id = ?',
        a.result, a.r ?? null, JSON.stringify({ ...a, lesson }), a.done ? 1 : 0, row.trade_id);
      if (!row.result && (a.result === 'win' || a.result === 'loss')) resolved.push({ userId: row.user_id, text: lesson });
    } catch (e) { console.log(`Review of trade ${row.trade_id} failed: ${e.message}`); }
  }
  return resolved;
}

function stats(rows) {
  const wins = rows.filter(x => x.result === 'win').length;
  return { results: rows.length, wins, losses: rows.length - wins, winRate: rows.length ? Math.round(wins / rows.length * 100) : null, totalR: round(rows.reduce((a, x) => a + x.r, 0)), averageR: rows.length ? round(rows.reduce((a, x) => a + x.r, 0) / rows.length) : null };
}

async function reviewSummary(uid) {
  const all = (await db.all('SELECT * FROM trade_reviews WHERE user_id = ? AND result IS NOT NULL ORDER BY trade_id', uid))
    .map(x => { const s = json(x.snapshot), d = json(x.detail), c = json(s.context); return { ...x, r: Number(x.r), s, d, c }; });
  const closed = all.filter(x => x.result === 'win' || x.result === 'loss');
  const losses = closed.filter(x => x.result === 'loss');
  const out = {
    meaning: 'Every suggestion, taken or not, judged from the moment it was suggested. Small groups are noise. Nothing changes the rules by itself.',
    notFilled: all.filter(x => x.result === 'not_filled').length,
    overall: stats(closed),
    taken: stats(closed.filter(x => x.taken)),
    skipped: stats(closed.filter(x => !x.taken)),
    howLossesHappened: {
      wentStraightToStop: losses.filter(x => x.d.mfe < 0.3).length,
      wereOneRInProfitFirst: losses.filter(x => x.d.mfe >= 1).length,
      stoppedThenTargetReached: losses.filter(x => x.d.targetAfterStop).length,
    },
    latest: closed.slice(-8).reverse().map(x => x.d.lesson),
    patterns: [],
  };
  const groups = [['market', x => x.s.name], ['direction', x => x.s.direction], ['session', x => x.c.session], ['grade', x => x.c.grade], ['higher timeframes', x => (against(x.c, x.s.direction).length ? 'not all agreeing' : 'all agreeing')]];
  for (const [label, keyOf] of groups) {
    const map = new Map();
    for (const x of closed) { const k = keyOf(x) || 'unknown'; if (!map.has(k)) map.set(k, []); map.get(k).push(x); }
    out[`by ${label}`] = [...map].map(([name, rows]) => ({ name, ...stats(rows) }));
    for (const g of out[`by ${label}`]) {
      if (g.results >= MIN_GROUP && Math.abs(g.averageR - out.overall.averageR) >= 0.5) out.patterns.push(`${g.name} (${label}): ${g.results} results, ${g.averageR}R average against ${out.overall.averageR}R overall.`);
    }
  }
  if (!out.patterns.length) out.patterns.push(closed.length < MIN_GROUP ? `Only ${closed.length} results so far; too few to call anything a pattern.` : 'No group differs clearly from the rest yet.');
  return out;
}

module.exports = { analyse, explain, updateReviews, reviewSummary };
