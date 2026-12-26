// Turns the strategy's result into a setup awaiting Yorn's approval.
// Every number comes from strategies.js; no AI is involved in the decision.
const db = require('./db');
const { getActiveMode } = require('./modes');
const { evaluateStrategies } = require('./playbook');
const { isMarketOpenFor } = require('./marketHours');
const { dueSoon, getCalendar } = require('./calendar');
const { checkRiskGuards, RULES } = require('./guards');

const watchlist = require('./watchlist');
const { getCandles } = require('./indicators');

const STRATEGY = 'playbook-v4';
const RISK = { 'A+': '0.5%', B: '0.25%' };
const ACTIVE = ['pending_approval', 'approved', 'open'];

// Setups still waiting from an earlier strategy are no longer valid.
db.ready.then(() => db.run("UPDATE trades SET status = 'expired', closed_at = CURRENT_TIMESTAMP WHERE status = 'pending_approval' AND (context IS NULL OR context NOT LIKE ?)", `%${STRATEGY}%`));

const price = v => v.toFixed(v > 100 ? 2 : 5);

async function getTradeRecommendation(uid, symbol, name = symbol) {
  if (!watchlist.some(a => a.symbol === String(symbol).toUpperCase())) {
    const message = `Unsupported symbol ${symbol}. Ren only has configured strategy costs and watchlist support for ${watchlist.map(a => a.symbol).join(', ')}.`;
    return { hasSetup: false, unsupportedSymbol: true, message, text: message };
  }
  if (!isMarketOpenFor(symbol)) {
    const message = `${name}'s market is closed right now.`;
    return { hasSetup: false, marketClosed: true, message, text: message };
  }

  // The index has holidays and early closes that the clock rule does not know, so old candles mean closed.
  if (symbol === 'US100') {
    const latest = (await getCandles(symbol, '15m', 300)).at(-1);
    if (Date.now() / 1000 - latest.time > 30 * 60) {
      const message = `${name} has no fresh prices, so I am treating its market as closed.`;
      return { hasSetup: false, marketClosed: true, message, text: message };
    }
  }

  // News filter: no new setups in the 30 minutes before a high-impact USD or EUR event.
  try {
    const calendar = await getCalendar();
    const failClosed = process.env.REN_CALENDAR_FAIL_CLOSED !== 'false';
    if (!calendar.available && failClosed) {
      const message = 'No new setups: the economic calendar is unavailable or stale, so I cannot safely verify high-impact USD/EUR news. Restore the calendar feed or set REN_CALENDAR_FAIL_CLOSED=false to explicitly disable this protection.';
      return { hasSetup: false, calendarUnavailable: true, message, text: message };
    }
    const soon = await dueSoon();
    if (soon.length) {
      const message = `No new setups now: ${soon[0].title || 'a high-impact event'} is due within 30 minutes. I wait until it has passed.`;
      return { hasSetup: false, message, text: message };
    }
  } catch (e) {
    if (process.env.REN_CALENDAR_FAIL_CLOSED !== 'false') {
      const message = 'No new setups: the economic calendar check failed, so I cannot safely verify high-impact USD/EUR news.';
      return { hasSetup: false, calendarUnavailable: true, message, text: message };
    }
    console.error('Calendar check failed:', e.message);
  }

  const blocked = await checkRiskGuards(uid);
  if (blocked) return { hasSetup: false, riskBlocked: true, message: blocked, text: blocked };

  const s = await evaluateStrategies(symbol, name);
  const tick = ok => (ok ? 'yes' : 'no');
  console.log(`${name}: 4h trend ${tick(s.checks.bias)} | fresh 1h zone ${tick(s.checks.zone)} | 15m CHoCH ${tick(s.checks.confirm)} | sweep ${tick(s.checks.sweep)} | 1:2 room ${tick(s.checks.rr)}`);

  if (!s.hasSetup) return { hasSetup: false, message: s.message, text: s.message };

  const existing = await db.get(`SELECT * FROM trades WHERE user_id = ? AND symbol = ? AND direction = ? AND status IN (${ACTIVE.map(() => '?').join(',')})`, uid, symbol, s.direction, ...ACTIVE);
  if (existing) {
    const message = `I am already tracking a ${s.direction.toLowerCase()} on ${name}.`;
    return { hasSetup: false, duplicateBlocked: true, message, text: message };
  }

  // At most RULES.maxOpenTrades live trades at once, and never two on the same pair (that would be a hedge).
  // Pending approvals reserve capacity too, so parallel scans cannot queue more trades than the live limit.
  const liveRows = await db.all("SELECT symbol, name, direction, status FROM trades WHERE user_id = ? AND status IN ('pending_approval', 'approved', 'open')", uid);
  const sameSymbol = liveRows.find(t => t.symbol === symbol);
  if (sameSymbol || liveRows.length >= RULES.maxOpenTrades) {
    const message = sameSymbol
      ? `A ${sameSymbol.direction.toLowerCase()} on ${sameSymbol.name} is already pending or active. One setup per pair, so I am holding this ${name} setup back.`
      : `${liveRows.length} trades are already pending or active, the maximum of ${RULES.maxOpenTrades}. I am holding this ${name} setup back.`;
    return { hasSetup: false, duplicateBlocked: true, message, text: message };
  }

  const takeProfit = s.ratio === '1:3' ? s.target3R : s.target2R;
  const mode = ((await getActiveMode()) || { name: 'pulse' }).name.toLowerCase();

  const sweep = s.signals.sweep;
  const summary = `${s.grade}: with the 4h trend, 1h break of structure, ${sweep ? 'liquidity swept' : 'no liquidity sweep'}, 15m CHoCH, entry at the ${s.entryKinds.join(' + ')}. Not backtested.`;
  const context = JSON.stringify({ strategy: STRATEGY, category: s.category, unproven: !!s.unproven, checklist: s.checklist, grade: s.grade, tags: s.tags, confirmations: s.strategiesUsed, tp1: s.target1R, tp2: s.target2R, tp3: s.target3R, confidence: s.confidence,
    bias: s.biasText, confirmation: s.confirmation, missing: s.missing,
    invalidIf: `15M closes ${s.direction === 'SELL' ? 'above' : 'below'} ${price(s.invalidAt)} (the zone)`,
    pair: symbol, opportunityId: s.opportunityId, target: s.target, netRR: s.netRR, costs: s.costs, score: s.score, scoreParts: s.scoreParts,
    signals: s.signals, otherSignals: (s.signals && s.signals.others) || [], obBoundary: s.obBoundary,
    overlay: { type: s.zoneType, tf: s.zoneTf, high: s.zoneHigh, low: s.zoneLow, liquidity: s.liquidity.price, liquidityKind: s.liquidity.kind },
    summary });

  // Reserve a slot and insert the pending setup atomically. The per-user lock serializes
  // concurrent scans on Postgres; SQLite's IMMEDIATE transaction provides the same guarantee.
  const reservation = await db.transaction(async tx => {
    if (db.isPg) await tx.get('SELECT pg_advisory_xact_lock(72419032, ?)', uid);
    const rows = await tx.all("SELECT symbol, direction FROM trades WHERE user_id = ? AND status IN ('pending_approval', 'approved', 'open')", uid);
    if (rows.some(t => t.symbol === symbol)) return { ok: false, message: `A setup on ${name} is already pending or active.` };
    if (rows.length >= RULES.maxOpenTrades) return { ok: false, message: `The maximum of ${RULES.maxOpenTrades} pending or active trades has been reached.` };
    await tx.run(`INSERT INTO trades (user_id, symbol, name, direction, entry, stop_loss, take_profit, ratio, status, mode, context)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?)`,
      uid, symbol, name, s.direction, s.entry, s.stopLoss, takeProfit, s.ratio, mode, context);
    return { ok: true };
  });
  if (!reservation.ok) return { hasSetup: false, duplicateBlocked: true, message: reservation.message, text: reservation.message };

  const text = [
    `Pair: ${name}   Direction: ${s.direction}   Grade: ${s.grade}   Liquidity sweep: ${sweep ? 'yes' : 'no'}`,
    `4H: ${s.biasText}`,
    `1H: break of structure at ${price(s.bosLevel)}${sweep ? `, liquidity taken at ${price(s.liquidity.price)} (${s.liquidity.kind})` : ''}`,
    `Zone: ${price(s.zoneLow)}-${price(s.zoneHigh)}`,
    `15M: ${s.confirmation}`,
    `Entry ${price(s.entry)} | Stop ${price(s.stopLoss)} | TP1 ${price(s.target1R)} | TP2 ${price(s.target2R)} | TP3 ${price(s.target3R)} | RR ${s.ratio}`,
    `Target liquidity: ${price(s.target.price)} (${s.target.source}) | Net reward to risk after estimated costs: ${s.netRR}`,
    `Strategies used: [${s.strategiesUsed.join(', ')}]`,
    s.missing.length ? `Not present: ${s.missing.join('; ')}.` : 'Every extra is present.',
    `Risk: at most ${RISK[s.grade]} of your account. At 1:1.5 close half and move the stop to entry. Close by 11pm.`,
    `Invalid if a 15M candle closes beyond ${price(s.invalidAt)}.`,
    `Feed: ${symbol === 'US100' ? 'Deriv US Tech 100' : 'Twelve Data'} candles. These rules are not backtested, so use demo.`,
    'Awaiting your approval.',
  ].join('\n');

  return {
    hasSetup: true, text, status: 'pending_approval', grade: s.grade, confidence: s.confidence,
    strategiesUsed: s.strategiesUsed, direction: s.direction, entry: s.entry, stopLoss: s.stopLoss, takeProfit, ratio: s.ratio,
  };
}

module.exports = { getTradeRecommendation };
