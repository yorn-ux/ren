// Turns the strategy's result into a setup awaiting Yorn's approval.
// Every number comes from strategies.js; no AI is involved in the decision.
const db = require('./db');
const { getActiveMode } = require('./modes');
const { evaluateStrategies } = require('./strategies');
const { isMarketOpenFor } = require('./marketHours');

const STRATEGY = 'playbook-v2';
const ACTIVE = ['pending_approval', 'approved', 'open'];

// Setups still waiting from an earlier strategy are no longer valid.
db.ready.then(() => db.run("UPDATE trades SET status = 'expired', closed_at = CURRENT_TIMESTAMP WHERE status = 'pending_approval' AND (context IS NULL OR context NOT LIKE ?)", `%${STRATEGY}%`));

const price = v => v.toFixed(v > 100 ? 2 : 5);

async function getTradeRecommendation(uid, symbol, name = symbol) {
  if (!isMarketOpenFor(symbol)) {
    const message = `${name}'s market is closed right now.`;
    return { hasSetup: false, marketClosed: true, message, text: message };
  }

  const s = await evaluateStrategies(symbol, name);
  const tick = ok => (ok ? 'yes' : 'no');
  console.log(`${name}: 4h bias ${tick(s.checks.bias)} | 1h/4h zone ${tick(s.checks.zone)} | 15m sweep ${tick(s.checks.sweep)} | confirmation ${tick(s.checks.confirm)} | 1:2 room ${tick(s.checks.rr)}`);

  if (!s.hasSetup) return { hasSetup: false, message: s.message, text: s.message };

  const existing = await db.get(`SELECT * FROM trades WHERE user_id = ? AND symbol = ? AND direction = ? AND status IN (${ACTIVE.map(() => '?').join(',')})`, uid, symbol, s.direction, ...ACTIVE);
  if (existing) {
    const message = `I am already tracking a ${s.direction.toLowerCase()} on ${name}.`;
    return { hasSetup: false, duplicateBlocked: true, message, text: message };
  }

  // One trade at a time: while one is approved or live, no new setups.
  const live = await db.get("SELECT name, direction FROM trades WHERE user_id = ? AND status IN ('approved', 'open') LIMIT 1", uid);
  if (live) {
    const message = `A ${live.direction.toLowerCase()} on ${live.name} is already live. One trade at a time, so I am holding this ${name} setup back.`;
    return { hasSetup: false, duplicateBlocked: true, message, text: message };
  }

  const takeProfit = s.ratio === '1:3' ? s.target3R : s.target2R;
  const mode = ((await getActiveMode()) || { name: 'pulse' }).name.toLowerCase();

  const summary = `Sweep of ${s.liquidity.kind} into a ${s.fresh ? 'fresh ' : ''}${s.zoneTf.toUpperCase()} ${s.zoneType === 'supply' ? 'supply' : 'demand'}${s.zoneKind === 'failed' ? ' (failed and flipped)' : ''}, ${s.tags.includes('bos_15m') ? '15m break of structure' : 'no 15m break yet'}, ${s.tags.includes('rejection') ? 'rejection at entry' : 'no clear rejection'}. Strategies: ${['liquidity sweep', 'S/D zone', s.tags.includes('bos_15m') && 'BOS', s.tags.includes('trendline') && 'trendline'].filter(Boolean).join(' + ')}.`;

  await db.run(`INSERT INTO trades (user_id, symbol, name, direction, entry, stop_loss, take_profit, ratio, status, mode, context)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?)`,
    uid, symbol, name, s.direction, s.entry, s.stopLoss, takeProfit, s.ratio, mode,
      JSON.stringify({ strategy: STRATEGY, grade: s.grade, tags: s.tags, confirmations: s.strategiesUsed, tp1: s.target1R, tp2: s.target2R, tp3: s.target3R, confidence: s.confidence,
        bias: s.biasText, confirmation: s.confirmation, missing: s.missing,
        invalidIf: `1H closes ${s.direction === 'SELL' ? 'above' : 'below'} ${price(s.direction === 'SELL' ? s.zoneHigh : s.zoneLow)}`,
        overlay: { type: s.zoneType, tf: s.zoneTf, high: s.zoneHigh, low: s.zoneLow, liquidity: s.liquidity.price, liquidityKind: s.liquidity.kind },
        summary }));

  const missing = s.missing.length ? `Missing: ${s.missing.join('; ')}.` : 'Nothing missing.';
  const text = [
    `Pair: ${name}   Direction: ${s.direction}   Confidence: ${s.confidence}% (${s.grade} rule-of-thumb, not a probability)   Grade: ${s.grade}`,
    `Bias (4H): ${s.biasText}`,
    `Zone (${s.zoneTf}): ${price(s.zoneLow)}-${price(s.zoneHigh)}, ${s.fresh ? 'fresh' : 'tested once'}, ${s.zoneKind}`,
    `Liquidity swept: ${price(s.liquidity.price)}, ${s.liquidity.kind}, about ${s.liquidity.minutesAgo} minutes ago`,
    `Confirmation (15m): ${s.confirmation}`,
    `Entry ${price(s.entry)} | Stop ${price(s.stopLoss)} | TP1 ${price(s.target1R)} | TP2 ${price(s.target2R)} | TP3 ${price(s.target3R)} | RR ${s.ratio}`,
    `Strategies used: [${s.strategiesUsed.join(', ')}]`,
    `Tags: ${s.tags.join(', ')}`,
    `${missing} Take partials at TP1 to TP3 and move the stop to breakeven after TP1.`,
    `What would invalidate: a close back beyond ${price(s.stopLoss)}, or a 4H close through the zone's far edge. Check the News page for high-impact events.`,
    `Feed: Twelve Data candles (Binance for crypto).`,
    'Awaiting your approval.',
  ].join('\n');

  return {
    hasSetup: true, text, status: 'pending_approval', grade: s.grade, confidence: s.confidence,
    strategiesUsed: s.strategiesUsed, direction: s.direction, entry: s.entry, stopLoss: s.stopLoss, takeProfit, ratio: s.ratio,
  };
}

module.exports = { getTradeRecommendation };
