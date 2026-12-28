// What Ren last decided about each market, and why (the playbook's step 9). A row is added only when
// the decision or its reason changes, so the log stays readable.
const db = require('./db');

async function record(symbol, decision, reason, analysis = null) {
  try {
    const last = await db.get('SELECT decision, reason FROM decisions WHERE symbol = ? ORDER BY id DESC LIMIT 1', symbol);
    if (last && last.decision === decision && last.reason === reason) return;
    await db.run('INSERT INTO decisions (symbol, decision, reason, score, context) VALUES (?, ?, ?, ?, ?)',
      symbol, decision, reason, analysis?.score ?? null, JSON.stringify(analysis?.context || {}));
  } catch (err) { console.log(`Could not record the ${symbol} decision: ${err.message}`); }
}

module.exports = { record };
