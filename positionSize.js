// Position size from the broker's own contract numbers. Nothing is assumed: a missing value is an error.
// Money lost per 1 lot at the stop = (stop distance / tick size) * tick value (in the account currency).
const { CONFIG } = require('./smcConfig');

function positionSize({ equity, riskPct = CONFIG.risk.defaultRiskPct, entry, stop, tickSize, tickValue, minLot, lotStep = minLot }) {
  const need = { equity, entry, stop, tickSize, tickValue, minLot, lotStep };
  const missing = Object.entries(need).filter(([, v]) => !(Number(v) > 0)).map(([k]) => k);
  if (missing.length) return { ok: false, error: `I need these from your broker or account: ${missing.join(', ')}.` };
  if (!(riskPct > 0) || riskPct > CONFIG.risk.maxRiskPct) return { ok: false, error: `Risk must be above 0 and at most ${CONFIG.risk.maxRiskPct}%.` };
  const distance = Math.abs(Number(entry) - Number(stop));
  if (!distance) return { ok: false, error: 'Entry and stop cannot be the same price.' };
  const riskAmount = Number(equity) * riskPct / 100;
  const perLot = distance / Number(tickSize) * Number(tickValue);
  const lots = Math.floor(riskAmount / perLot / Number(lotStep) + 1e-9) * Number(lotStep);
  const rounded = Math.round(lots * 1e6) / 1e6;
  if (rounded < Number(minLot)) return { ok: false, error: `Even the smallest lot (${minLot}) would risk more than ${riskPct}%. Skip this trade.` };
  return { ok: true, lots: rounded, riskAmount: Math.round(riskAmount * 100) / 100, actualRisk: Math.round(rounded * perLot * 100) / 100, riskPct };
}

module.exports = { positionSize };
