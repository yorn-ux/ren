// Turns the strategy's result into a setup awaiting Yorn's approval.
// Every number comes from strategies.js; no AI is involved in the decision.
const db = require('./db');
const { getActiveMode } = require('./modes');
const { evaluateStrategies } = require('./strategies');
const { isMarketOpenFor } = require('./marketHours');

const STRATEGY = 'm15-zone-entry';
const ACTIVE = ['pending_approval', 'approved', 'open'];

// Setups still waiting from an earlier strategy are no longer valid.
db.prepare("UPDATE trades SET status = 'expired', closed_at = CURRENT_TIMESTAMP WHERE status = 'pending_approval' AND (context IS NULL OR context NOT LIKE ?)")
  .run(`%${STRATEGY}%`);

const price = v => v.toFixed(v > 100 ? 2 : 5);

async function getTradeRecommendation(symbol, name = symbol) {
  if (!isMarketOpenFor(symbol)) {
    const message = `${name}'s market is closed right now.`;
    return { hasSetup: false, marketClosed: true, message, text: message };
  }

  const s = await evaluateStrategies(symbol, name);
  const tick = ok => (ok ? 'yes' : 'no');
  console.log(`${name}: 4h bias ${tick(s.checks.bias)} | 1h BOS ${tick(s.checks.bos)} | 1h trendline ${tick(s.checks.trendline)} | 15m zone ${tick(s.checks.zone)} | sweep ${tick(s.checks.sweep)}`);

  if (!s.hasSetup) return { hasSetup: false, message: s.message, text: s.message };

  const existing = db.prepare(`SELECT * FROM trades WHERE symbol = ? AND direction = ? AND status IN (${ACTIVE.map(() => '?').join(',')})`)
    .get(symbol, s.direction, ...ACTIVE);
  if (existing) {
    const message = `I am already tracking a ${s.direction.toLowerCase()} on ${name}.`;
    return { hasSetup: false, duplicateBlocked: true, message, text: message };
  }

  const takeProfit = s.ratio === '1:3' ? s.target3R : s.target2R;
  const mode = (getActiveMode() || { name: 'pulse' }).name.toLowerCase();

  db.prepare(`INSERT INTO trades (symbol, name, direction, entry, stop_loss, take_profit, ratio, status, mode, context)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?)`)
    .run(symbol, name, s.direction, s.entry, s.stopLoss, takeProfit, s.ratio, mode,
      JSON.stringify({ strategy: STRATEGY, confirmations: s.strategiesUsed }));

  const text = `${s.direction} setup on ${name}. The 4h and 1h structure agree, the trendline is holding, price reacted at a 15m ${s.zoneType} zone (${s.zoneKind}), and liquidity was swept. `
    + `Entry ${price(s.entry)}, stop ${price(s.stopLoss)}, target ${price(takeProfit)}, ratio ${s.ratio}. It awaits your approval.`;

  return {
    hasSetup: true, text, status: 'pending_approval', grade: 'A+', confidence: 'high',
    strategiesUsed: s.strategiesUsed, direction: s.direction, entry: s.entry, stopLoss: s.stopLoss, takeProfit, ratio: s.ratio,
  };
}

module.exports = { getTradeRecommendation };
