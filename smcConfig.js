// Every number of the Master SMC playbook (knowledge/master-playbook.md), in one place.
// The values are the playbook's starting values, or the simplest reading of its words where it gives
// no number. NONE has been backtested. Override with JSON in REN_SMC_CONFIG.
const { merge } = require('./strategyConfig');

const DEFAULTS = {
  // No suggestions or approvals for symbols listed here. Both markets are on by Yorn's choice (30 Dec 2026), for demo
  // suggestions and learning, although both lost in backtests (research/PROTOCOL.md).
  suspended: [],
  // ---- risk and daily limits (playbook sections 3 and 10) ----
  risk: {
    defaultRiskPct: 0.25,
    maxRiskPct: 0.5,
    maxPerSymbolPerDay: 2,     // executed (approved) trades
    maxTotalPerDay: 4,
    maxDailyLossPct: 0.75,
    maxWeeklyLossPct: 2,
    maxConsecutiveLosses: 2,   // in one day
    maxOpenTrades: 3,          // never two on the same market
    maxSuggestionsPerDay: 8,   // stops a stream of setups you keep rejecting
  },
  minRR: 2,
  preferredRR: 3,
  minNetRR: 1.5,               // after estimated spread and slippage

  // ---- scoring (section 12) ----
  minScore: 80,
  aPlusScore: 90,

  // ---- news (section 9), minutes ----
  news: { before: 15, after: 15, majorBefore: 30, majorAfter: 30 },

  // ---- sessions (section 7): wall-clock time in each place, so daylight saving is handled ----
  sessions: {
    asian: { tz: 'Europe/London', from: '00:00', to: '07:00' },
    london: { tz: 'Europe/London', from: '08:00', to: '13:00' },
    newYork: { tz: 'America/New_York', from: '09:30', to: '16:00' },
  },
  // When new setups are allowed, and the part of that window which scores full session points.
  windows: {
    'XAU/USD': { tz: 'Europe/London', from: '08:00', to: '17:00', prime: [['08:00', '11:00'], ['13:00', '16:00']] },
    US100: { tz: 'America/New_York', from: '09:45', to: '14:00', prime: [['09:45', '11:30']] },
  },

  // ---- detection ----
  swing: 2,                    // candles each side of a swing
  equalAtr: 0.15,              // swings this close (15m ATR) are equal highs/lows
  sweepRecent15: 16,           // the sweep is within the last N closed 15m candles
  reclaimCandles: 2,           // a close back across the level on the sweep candle or the next N
  breakRecent5: 24,            // the 5m CHOCH/BOS is within the last N closed 5m candles
  displacementBody: 1.5,       // body vs the median body of the previous 20 candles
  displacementStrong: 2.5,
  bodyShare: 0.6,              // body as a share of the candle's range
  stopBufferAtr: 0.1,          // room beyond the swept wick (15m ATR)
  maxStopAtrH1: 2,
  abnormalRangeAtr: 5,         // a 5m candle this many ATRs long means abnormal conditions
  maxSpreadOfRisk: 0.2,        // the spread may be at most this share of the stop distance
  staleSeconds: 900,
};

let fromEnv = {};
try { if (process.env.REN_SMC_CONFIG) fromEnv = JSON.parse(process.env.REN_SMC_CONFIG); } catch (e) { console.log('REN_SMC_CONFIG is not valid JSON; using defaults.'); }
const CONFIG = merge(DEFAULTS, fromEnv);

module.exports = { CONFIG, DEFAULTS, resolveSmc: o => (o ? merge(CONFIG, o) : CONFIG) };
