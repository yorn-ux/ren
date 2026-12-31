// Turns the strategy's result into a setup awaiting Yorn's approval.
// Every number comes from strategies.js; no AI is involved in the decision.
const db = require('./db');
const { getActiveMode } = require('./modes');
// REN_ENGINE=v4 brings back the earlier 4h/1h/15m rules. The daily limits apply to both.
// Donchian breakout is the live engine. The others are on hold: REN_ENGINE=smc or REN_ENGINE=v4 brings one back.
const DONCHIAN = !['smc', 'v4'].includes(process.env.REN_ENGINE);
const OLD = process.env.REN_ENGINE === 'v4';
const donchian = require('./donchianLive');
const { evaluateStrategies } = require(OLD ? './playbook' : './smc');
const { CONFIG } = require('./smcConfig');
const { getPrefs } = require('./prefs');
const { isMarketOpenFor } = require('./marketHours');
const { newsWindow, getCalendar } = require('./calendar');
const { checkRiskGuards, state, stopReason, symbolReason, RULES } = require('./guards');
const { record } = require('./decisions');

const watchlist = require('./watchlist');
const { getCandles } = require('./indicators');

const STRATEGY = DONCHIAN ? donchian.STRATEGY : OLD ? 'playbook-v4' : 'playbook-v5';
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

  if (!DONCHIAN && CONFIG.suspended.includes(symbol)) {
    const message = `${name} is suspended: its backtest lost and its rules are being researched. I will not suggest trades on it.`;
    return { hasSetup: false, suspended: true, message, text: message };
  }

  // The index has holidays and early closes that the clock rule does not know, so old candles mean closed.
  if (symbol === 'US100') {
    const latest = (await getCandles(symbol, '15m', 300)).at(-1);
    if (Date.now() / 1000 - latest.time > 30 * 60) {
      const message = `${name} has no fresh prices, so I am treating its market as closed.`;
      return { hasSetup: false, marketClosed: true, message, text: message };
    }
  }

  if (DONCHIAN) return recommendDonchian(uid, symbol, name);

  // News filter: no new setups around a high-impact USD release.
  let newsMinutes = null;
  try {
    const calendar = await getCalendar();
    const failClosed = process.env.REN_CALENDAR_FAIL_CLOSED !== 'false';
    if (!calendar.available && failClosed) {
      const message = 'No new setups: the economic calendar is unavailable or stale, so I cannot safely verify high-impact USD news. Restore the calendar feed or set REN_CALENDAR_FAIL_CLOSED=false to explicitly disable this protection.';
      await record(symbol, 'NO TRADE', 'The news filter could not be verified');
      return { hasSetup: false, calendarUnavailable: true, message, text: message };
    }
    const news = await newsWindow(CONFIG.news);
    newsMinutes = news.minutesToNext;
    if (news.blocking) {
      const message = `No new setups now: ${news.blocking.title || 'a high-impact event'} is too close. I wait until price has settled after it.`;
      await record(symbol, 'NO TRADE', message);
      return { hasSetup: false, message, text: message };
    }
  } catch (e) {
    if (process.env.REN_CALENDAR_FAIL_CLOSED !== 'false') {
      const message = 'No new setups: the economic calendar check failed, so I cannot safely verify high-impact USD news.';
      return { hasSetup: false, calendarUnavailable: true, message, text: message };
    }
    console.error('Calendar check failed:', e.message);
  }

  const blocked = await checkRiskGuards(uid, Date.now(), symbol);
  if (blocked) return { hasSetup: false, riskBlocked: true, message: blocked, text: blocked };

  const s = await evaluateStrategies(symbol, name, { newsMinutes });
  const tick = ok => (ok ? 'yes' : 'no');
  console.log(`${name}: trend ${tick(s.checks.bias)} | sweep ${tick(s.checks.sweep)} | structure shift ${tick(s.checks.confirm)} | entry zone ${tick(s.checks.zone)} | 1:2 room ${tick(s.checks.rr)}${s.score ? ` | score ${s.score}` : ''}`);

  if (!s.hasSetup) {
    await record(symbol, s.decision || 'NO TRADE', s.message, s);
    return { hasSetup: false, decision: s.decision, dataUnavailable: s.dataUnavailable, message: s.message, text: s.message };
  }
  await record(symbol, s.direction, s.setupText, s);

  // The same opportunity is never suggested twice, even after it was rejected or closed.
  if (s.opportunityId) {
    const seen = await db.get('SELECT id FROM trades WHERE user_id = ? AND symbol = ? AND context LIKE ?', uid, symbol, `%"opportunityId":"${s.opportunityId}"%`);
    if (seen) {
      const message = `I have already suggested this ${name} setup once.`;
      return { hasSetup: false, duplicateBlocked: true, message, text: message };
    }
  }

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

  const takeProfit = s.takeProfit ?? (s.ratio === '1:3' ? s.target3R : s.target2R);
  const riskPct = Math.min((await getPrefs(uid)).riskPct, CONFIG.risk.maxRiskPct);
  const mode = ((await getActiveMode()) || { name: 'pulse' }).name.toLowerCase();

  const sweep = s.signals.sweep;
  const summary = `${s.grade}${s.score ? ` (${s.score}/100)` : ''}: ${s.biasText}, ${s.setupText}, entry at the ${s.entryKinds.join(' + ')}. Not backtested.`;
  const context = JSON.stringify({ strategy: STRATEGY, category: s.category, unproven: !!s.unproven, checklist: s.checklist, grade: s.grade, tags: s.tags, confirmations: s.strategiesUsed, tp1: s.takeProfit ?? s.target1R, tp2: s.takeProfit2 ?? s.target2R, tp3: s.target3R, confidence: s.confidence,
    bias: s.biasText, confirmation: s.confirmation, missing: s.missing,
    invalidIf: `15M closes ${s.direction === 'SELL' ? 'above' : 'below'} ${price(s.invalidAt)}`,
    pair: symbol, opportunityId: s.opportunityId, target: s.target, netRR: s.netRR, costs: s.costs, score: s.score, scoreParts: s.scoreParts,
    riskPct, session: s.session, model: s.model || s.setupText, liquidityEvent: `${s.liquidity.kind} at ${price(s.liquidity.price)}`, setupStatus: s.status,
    signals: s.signals, otherSignals: (s.signals && s.signals.others) || [], obBoundary: s.obBoundary,
    overlay: { type: s.zoneType, tf: s.zoneTf, high: s.zoneHigh, low: s.zoneLow, liquidity: s.liquidity.price, liquidityKind: s.liquidity.kind },
    summary });

  const reservation = await reserve(uid, symbol, name, [s.direction, s.entry, s.stopLoss, takeProfit, s.ratio, mode, context]);
  if (!reservation.ok) return { hasSetup: false, duplicateBlocked: true, message: reservation.message, text: reservation.message };

  const risk = Math.abs(s.entry - s.stopLoss);
  const text = [
    'REN TRADE ANALYSIS',
    `Instrument: ${symbol === 'US100' ? 'USTEC (US100)' : 'XAUUSD'}   Direction: ${s.direction}   Status: ${s.status || 'WAITING'}`,
    `Time: ${new Date().toLocaleString('en-GB', { timeZone: 'Africa/Nairobi' })} Nairobi${s.session ? `   Session: ${s.session}` : ''}`,
    `Current price: ${price(s.price)}`,
    `Bias: ${s.biasText}`,
    `Liquidity: ${s.liquidity.kind} at ${price(s.liquidity.price)} swept`,
    `Structure: ${s.confirmation}`,
    `Zone: ${s.entryKinds.join(' + ')} ${price(s.zoneLow)}-${price(s.zoneHigh)}${s.location ? ` (${s.location})` : ''}`,
    `Entry ${price(s.entry)} | Stop ${price(s.stopLoss)}`,
    `TP1 ${price(takeProfit)} (${s.target.source})${s.takeProfit2 ? ` | TP2 ${price(s.takeProfit2)}` : ''}`,
    `Reward to risk ${Math.round(Math.abs(takeProfit - s.entry) / risk * 10) / 10} (after estimated costs ${s.netRR})`,
    `Score: ${s.score ? `${s.score}/100 (${s.grade})` : s.grade}`,
    `Risk: ${riskPct}% of your account. Ask me for the lot size with your balance and your broker's contract numbers.`,
    `Invalid if a 15M candle closes beyond ${price(s.invalidAt)}.`,
    `Feed: ${symbol === 'US100' ? 'Deriv US Tech 100' : 'Twelve Data'} candles. Spread is assumed, not live: check it before entering. Backtests of 2024 to 2026 show no demonstrated edge: demo only.`,
    `FINAL DECISION: ${s.direction}, awaiting your approval.`,
  ].join('\n');

  return {
    hasSetup: true, text, status: 'pending_approval', grade: s.grade, confidence: s.confidence,
    strategiesUsed: s.strategiesUsed, direction: s.direction, entry: s.entry, stopLoss: s.stopLoss, takeProfit, ratio: s.ratio,
  };
}

// Reserve a slot and insert the pending setup atomically. The per-user lock serializes
// concurrent scans on Postgres; SQLite's IMMEDIATE transaction provides the same guarantee.
function reserve(uid, symbol, name, values) {
  return db.transaction(async tx => {
    if (db.isPg) await tx.get('SELECT pg_advisory_xact_lock(72419032, ?)', uid);
    const today = await state(uid, Date.now(), tx);
    const limit = stopReason(today) || symbolReason(today, symbol, name);
    if (limit) return { ok: false, message: limit };
    const rows = await tx.all("SELECT symbol, direction FROM trades WHERE user_id = ? AND status IN ('pending_approval', 'approved', 'open')", uid);
    if (rows.some(t => t.symbol === symbol)) return { ok: false, message: `A setup on ${name} is already pending or active.` };
    if (rows.length >= RULES.maxOpenTrades) return { ok: false, message: `The maximum of ${RULES.maxOpenTrades} pending or active trades has been reached.` };
    const [direction, entry, stop, target, ratio, mode, context] = values;
    await tx.run(`INSERT INTO trades (user_id, symbol, name, direction, entry, stop_loss, take_profit, ratio, status, mode, context)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?)`,
      uid, symbol, name, direction, entry, stop, target, ratio, mode, context);
    return { ok: true };
  });
}

// Donchian breakout: deterministic, no grade, no fixed target.
async function recommendDonchian(uid, symbol, name) {
  const blocked = await checkRiskGuards(uid, Date.now(), symbol);
  if (blocked) return { hasSetup: false, riskBlocked: true, message: blocked, text: blocked };

  const s = await donchian.signal(symbol);
  if (!s.hasSetup) {
    const message = `${name}: ${s.message}`;
    await record(symbol, 'NO TRADE', message, {});
    return { hasSetup: false, message, text: message };
  }
  const id = `donchian-${symbol}-${s.signalTime}`;
  const seen = await db.get('SELECT id FROM trades WHERE user_id = ? AND symbol = ? AND context LIKE ?', uid, symbol, `%"opportunityId":"${id}"%`);
  if (seen) {
    const message = `I have already suggested this ${name} setup once.`;
    return { hasSetup: false, duplicateBlocked: true, message, text: message };
  }

  const riskPct = Math.min((await getPrefs(uid)).riskPct, CONFIG.risk.maxRiskPct);
  const mode = ((await getActiveMode()) || { name: 'pulse' }).name.toLowerCase();
  const long = s.direction === 'BUY';
  const exitRule = `an hourly close ${long ? 'below the lowest low' : 'above the highest high'} of the previous ${s.rules.exitPeriod} hours, or the stop`;
  const summary = `Breakout: the last hourly candle closed ${long ? 'above the high' : 'below the low'} of the previous ${s.rules.entryPeriod} hours. No fixed target; exit on ${exitRule}. Failed its test: demo only.`;
  const context = JSON.stringify({ strategy: donchian.STRATEGY, category: 'donchian', variant: s.variant, rules: s.rules, signalTime: s.signalTime,
    opportunityId: id, pair: symbol, riskPct, exitRule, summary, model: `Donchian ${s.rules.entryPeriod}/${s.rules.exitPeriod}`,
    invalidIf: `1H closes ${long ? 'below' : 'above'} the ${s.rules.exitPeriod}-hour channel`, confirmations: ['1h channel breakout'] });

  const reservation = await reserve(uid, symbol, name, [s.direction, s.entry, s.stopLoss, 0, 'trail', mode, context]);
  if (!reservation.ok) return { hasSetup: false, duplicateBlocked: true, message: reservation.message, text: reservation.message };
  await record(symbol, s.direction, summary, {});

  const text = [
    'REN TRADE ANALYSIS (Donchian breakout)',
    `Instrument: ${symbol === 'US100' ? 'USTEC (US100)' : 'XAUUSD'}   Direction: ${s.direction}`,
    `Entry about ${price(s.entry)} | Stop ${price(s.stopLoss)}`,
    `Target: none. I will tell you to close on ${exitRule}.`,
    `Risk: ${riskPct}% of your account.`,
    'Approve within an hour. This strategy did not pass its backtest: demo only.',
  ].join('\n');
  return { hasSetup: true, text, status: 'pending_approval', direction: s.direction, entry: s.entry, stopLoss: s.stopLoss, ratio: 'trail' };
}

module.exports = { getTradeRecommendation };
