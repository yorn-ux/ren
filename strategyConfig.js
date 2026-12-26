// Every numerical threshold of Ren's rule engine, in one place.
// NONE of these values has been backtested. They are starting values chosen by reasoning, not by testing.
// A backtest run (backtest/run.js) can override any of them with --config file.json; the live app uses
// these defaults, or the JSON in the REN_STRATEGY_CONFIG environment variable if you set it.

const DEFAULTS = {
  // ---- original rules (unchanged) ----
  swing: 3,              // candles each side that make a 15m swing high or low
  htfBosRecent: 60,
  sweepRecent: 12,
  equalAtr: 0.15,        // swing points this close (in ATR) count as equal highs/lows
  liquidityNearZoneAtr: 1.0,
  maxEntryAtr: 1.0,      // price may be at most this many 15m ATRs from entry
  stopBufferAtr: 0.1,    // room beyond the stop reference (1h ATR)
  maxRiskAtr1h: 2.0,     // the stop may be at most this many 1h ATRs away
  minRR: 2,              // gross reward to risk to the planned take profit; lower is rejected
  rejectionWick: 0.5,    // a rejection candle's wick is at least this share of its range
  swingHtf: 2,           // swing width on 1h and 4h
  h1SweepRecent: 24,     // the 1h sweep must be within the last N closed 1h candles
  displacementBody: 1.5, // displacement body vs median 1h body of the previous 20 candles
  displacementRange: 1.2,// displacement range vs 1h ATR
  maxPriorTests: 1,      // a zone tested more than this many times is skipped

  // ---- ablation switches (backtest experiments; the defaults below ARE the current live behaviour) ----
  reversalRequiresH4Zone: true,  // false: a reversal sweep does not need to sit at a 4h zone
  confirmMode: 'bos',            // 'either' | 'bos' | 'both' | 'tap' (see strategies.js). 'bos' = a 15m break of structure is required; a rejection candle alone is no longer enough. 'either' restores the old behaviour.

  // ---- target and cost validation (all categories) ----
  requireTarget: true,   // a real opposing liquidity target must exist ahead; no target means no trade
  maxMissing: 1,         // soft confirmations (FVG, 15m BOS, 4h zone) that may be missing. 1 = grade A+ and B only. Set 2 to allow grade C again (two missing, low confidence). Grade C was switched off after backtests showed it losing in both halves of 2025-2026 (see PR notes).
  minNetRR: 1.5,         // reward to risk AFTER spread, slippage and commission, at the planned take profit
  // Round-trip trading costs in PRICE units. These are PLACEHOLDERS: replace them with your broker's real
  // spread, commission and slippage before relying on the net numbers.
  costs: {
    'XAU/USD': { spread: 0.30, slippage: 0.10, commission: 0 },
    'EUR/USD': { spread: 0.00010, slippage: 0.00003, commission: 0.00007 },
    'US100': { spread: 2.0, slippage: 1.0, commission: 0 },
  },

  // ---- momentum continuation without a sweep ----
  momentum: {
    atrPeriod: 14,
    // 4h momentum gate. 'net' = net close move over h4NetWindow candles, in 4h ATR. 'efficiency' = net/path over
    // h4EfficiencyWindow candles. 'either' / 'both' combine them. 'off' disables the gate (for ablation tests).
    requireFreshBreak: true,   // false: the impulse may follow a break made by an earlier candle (ablation of break_not_this_impulse)
    h4Gate: 'either',
    h4NetWindow: 6,
    h4NetAtr: 0.75,            // experimental; the first version used 2.0
    h4EfficiencyWindow: 12,
    h4MinEfficiency: 0.25,
    opposingZoneAtr: 1.0,      // an unbroken opposing 4h zone this close ahead (in 4h ATR) blocks the trade
    opposingZoneIncludeTested: true, // true: tested zones count as barriers too
    recentH1: 20,              // the impulse must be within the last N closed 1h candles
    bosSwing: 'external',      // 'external' = major swing only; 'internal' = any 2-candle swing
    majorSwingWidth: 5,        // candles each side for a major (external) 1h swing
    minSwingProminenceAtr: 1.0,// a major swing must stand out this far (1h ATR) from the preceding 20 candles
    prominenceLookback: 20,
    atrExcludesImpulse: true,  // ATR for the leg and chop checks is measured on the candles BEFORE the impulse
    impulseLookback: 6,        // the impulse leg starts at the extreme of this many candles before the impulse
    maxLegAtr: 12,             // impulse leg (start to extreme) in 1h ATR(14) measured before the impulse; null switches it off
    minPullbackCandles: 2,
    minDepth: 0.1,             // pullback shallower than this share of the leg has not really started
    maxDepth: 0.9,            // deeper than this: rejected (the origin is the structural limit anyway)
    shallowDepth: 0.3,         // shallower than this needs a 15m break of structure, not just a rejection
    preferredDepth: [0.38, 0.62], // best score inside this band
    chopWindow: 20,
    minEfficiency: 0.15,       // trend efficiency of the 20 closes BEFORE the impulse
    stopMode: 'structure',     // 'structure' | 'pullback' | 'ob'
    allowPremium: true,
  },
  momentumGrade: { aPlus: 80, b: 60, c: 50 }, // score out of 100
};

function merge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

let fromEnv = {};
try { if (process.env.REN_STRATEGY_CONFIG) fromEnv = JSON.parse(process.env.REN_STRATEGY_CONFIG); } catch (e) { console.log('REN_STRATEGY_CONFIG is not valid JSON; using defaults.'); }
const LIVE = merge(DEFAULTS, fromEnv);

const resolve = overrides => (overrides ? merge(LIVE, overrides) : LIVE);

// Costs for a symbol or a display name ("Gold", "EURUSD"). Unknown markets get zero costs.
function costsFor(cfg, symbol = '') {
  const s = String(symbol).toUpperCase();
  const key = /XAU|GOLD/.test(s) ? 'XAU/USD' : /EUR/.test(s) ? 'EUR/USD' : /US100|NASDAQ/.test(s) ? 'US100' : null;
  const c = key && cfg.costs[key];
  return c ? { ...c, roundTrip: c.spread + 2 * c.slippage + c.commission } : { spread: 0, slippage: 0, commission: 0, roundTrip: 0 };
}

module.exports = { DEFAULTS, resolve, merge, costsFor };
