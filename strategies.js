// Ren's strategy, following Yorn's liquidity-sweep playbook (knowledge/liquidity-sweeps.md):
//   4h   bias       the latest break of structure sets the direction
//   1h/4h zone      a supply or demand zone, fresh or tested once, intact or failed-and-flipped,
//                   that agrees with the bias
//   15m  sweep      a wick through liquidity (equal highs/lows or a swing) into the zone that
//                   closes back inside, never a breakout
//   15m  confirm    a break of structure and/or a rejection candle; entry on the retest
// Stop beyond the sweep wick or the zone's far edge (whichever is farther), skipped when too wide.
// Target the next opposing liquidity, at least 1:2. Graded A+ or B; anything less is no trade.
// Only closed candles confirm anything. Every number comes from rules, never from an AI.
const { getCandles, calcATR } = require('./indicators');

const SETTINGS = {
  swing: 3,            // candles each side that make a swing high or low
  htfBosRecent: 60,    // a 4h BOS older than this many candles is stale
  sweepRecent: 12,     // the 15m sweep must be within the last N closed candles
  equalAtr: 0.15,      // swing points this close (in 15m ATR) count as equal highs/lows
  liquidityNearZoneAtr: 1.0, // the swept level must be inside or within this many ATR of the zone
  maxEntryAtr: 1.0,    // price may be at most this many 15m ATRs from entry
  stopBufferAtr: 0.1,  // room beyond the stop reference
  maxRiskAtr1h: 1.5,   // the stop may be at most this many 1h ATRs away ("keep it small")
  minRR: 2,            // reject anything lower than 1:2
  rejectionWick: 0.5,  // a rejection candle's wick is at least this share of its range
  maxPriorTests: 1,    // a zone tested more than this many times is skipped
};

// Nairobi clock: no new setups in the rollover, or late on Friday before the close.
const NAIROBI = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false });
function blockedByClock(now = new Date()) {
  const parts = Object.fromEntries(NAIROBI.formatToParts(now).map(p => [p.type, p.value]));
  const minutes = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  if (minutes >= 45 && minutes < 120) return 'It is the rollover window (12:45 to 2:00 AM Nairobi). I do not open setups now.';
  if (parts.weekday === 'Fri' && minutes >= 20 * 60) return 'The Friday close is near. I do not open new setups this late.';
  return null;
}

const isBuy = d => d === 'BUY';

// A swing is only known once "swing" candles have closed after it.
function findSwings(candles, n = SETTINGS.swing) {
  const highs = [], lows = [];
  for (let i = n; i < candles.length - n; i++) {
    const around = [...candles.slice(i - n, i), ...candles.slice(i + 1, i + n + 1)];
    if (around.every(c => c.high < candles[i].high)) highs.push({ index: i, price: candles[i].high });
    if (around.every(c => c.low > candles[i].low)) lows.push({ index: i, price: candles[i].low });
  }
  return { highs, lows };
}

// The most recent candle close beyond the last swing high or low.
function findBOS(candles, swings, n = SETTINGS.swing, recent = SETTINGS.bosRecent) {
  let event = null;
  const broken = new Set();
  for (let i = 0; i < candles.length; i++) {
    for (const [list, direction] of [[swings.highs, 'BUY'], [swings.lows, 'SELL']]) {
      const level = list.filter(s => s.index + n < i).at(-1);
      if (!level || broken.has(level)) continue;
      const through = isBuy(direction) ? candles[i].close > level.price : candles[i].close < level.price;
      if (through) {
        broken.add(level);
        event = { direction, level: level.price, index: i };
      }
    }
  }
  return event && candles.length - 1 - event.index < recent ? event : null;
}

// Line through the last two swing lows (rising) or swing highs (falling).
// It holds while no candle since has closed through it.
function findTrendline(candles, swings, direction) {
  const [a, b] = (isBuy(direction) ? swings.lows : swings.highs).slice(-2);
  if (!a || !b) return null;
  if (isBuy(direction) ? b.price <= a.price : b.price >= a.price) return null;

  const slope = (b.price - a.price) / (b.index - a.index);
  const at = i => b.price + slope * (i - b.index);
  for (let i = b.index + 1; i < candles.length; i++) {
    if (isBuy(direction) ? candles[i].close < at(i) : candles[i].close > at(i)) return null;
  }
  return { direction, level: at(candles.length - 1) };
}

// A tight base followed by a strong move away leaves a zone.
function findZones(candles) {
  const zones = [];
  for (let i = 5; i < candles.length - 5; i++) {
    const base = candles.slice(i - 5, i);
    const high = Math.max(...base.map(c => c.high));
    const low = Math.min(...base.map(c => c.low));
    const average = base.reduce((sum, c) => sum + (c.high - c.low), 0) / base.length;
    const move = candles[i + 5].close - candles[i].close;
    if (high - low < average * 3 && Math.abs(move) > average * 2) {
      zones.push({ type: move > 0 ? 'demand' : 'supply', high, low, formed: i + 5 });
    }
  }
  return zones;
}

const trim = c => c.slice(0, -1); // drop the forming candle

const overlaps = (c, z) => c.low <= z.high && c.high >= z.low;

// Overlapping zones from one formation are the same zone: keep the tightest.
function distinctZones(zones) {
  const kept = [];
  for (const z of zones) {
    const twin = kept.find(k => k.type === z.type && Math.abs(k.formed - z.formed) <= 8 && k.low <= z.high && k.high >= z.low);
    if (!twin) kept.push(z);
    else if (z.high - z.low < twin.high - twin.low) kept[kept.indexOf(twin)] = z;
  }
  return kept;
}

// Judge a zone on its own timeframe's closes (playbook section 4): it fails when a
// candle closes beyond its far edge, and flips; closing back across it cancels the failure.
// Tests are earlier visits of price into the zone, not counting the visit happening now.
function zoneState(candles, zone, recent) {
  const demand = zone.type === 'demand';
  let brokenAt = -1;
  for (let i = zone.formed + 1; i < candles.length; i++) {
    const c = candles[i];
    if (brokenAt < 0) {
      if (demand ? c.close < zone.low : c.close > zone.high) brokenAt = i;
    } else if (demand ? c.close > zone.high : c.close < zone.low) {
      return null;
    }
  }
  const from = (brokenAt < 0 ? zone.formed : brokenAt) + 1;
  let visits = 0, inVisit = false, lastVisitEnd = -1;
  for (let i = from; i < candles.length; i++) {
    if (overlaps(candles[i], zone)) { if (!inVisit) visits++; inVisit = true; lastVisitEnd = i; } else inVisit = false;
  }
  const visitingNow = lastVisitEnd >= candles.length - recent;
  return {
    failed: brokenAt >= 0,
    direction: (zone.type === 'demand') === (brokenAt < 0) ? 'BUY' : 'SELL',
    priorTests: Math.max(0, visits - (visitingNow ? 1 : 0)),
  };
}

// Equal highs/lows count as clearer liquidity than a lone swing.
function liquidityLevels(swings, direction, atr, n = SETTINGS.swing, before = Infinity) {
  const list = (isBuy(direction) ? swings.lows : swings.highs).filter(s => s.index + n < before);
  return list.map(s => ({ ...s, equal: list.some(o => o !== s && Math.abs(o.price - s.price) <= atr * SETTINGS.equalAtr) }));
}

function wickShare(c, direction) {
  const range = c.high - c.low;
  if (range <= 0) return 0;
  return (isBuy(direction) ? Math.min(c.open, c.close) - c.low : c.high - Math.max(c.open, c.close)) / range;
}

function analyze({ h4, h1, m15 }, name = 'Market', now = new Date()) {
  const closed15 = trim(m15), closed1 = trim(h1), closed4 = trim(h4);
  const price = m15.at(-1).close;
  const atr = calcATR(closed15, 14), atr1 = calcATR(closed1, 14);
  const checks = { bias: false, zone: false, sweep: false, confirm: false, rr: false };
  if (closed15.length < 60 || closed1.length < 40 || closed4.length < 30 || !atr || !atr1) {
    return { hasSetup: false, price, checks, message: `${name}: not enough price history yet.` };
  }
  const none = (why, direction = null) => ({ hasSetup: false, price, checks, direction, message: `No setup on ${name}. ${why}` });

  const clock = blockedByClock(now);
  if (clock) return none(clock);

  // Bias (4h)
  const bias = findBOS(closed4, findSwings(closed4), SETTINGS.swing, SETTINGS.htfBosRecent);
  if (!bias) return none('The 4h chart shows no recent break of structure.');
  const direction = bias.direction;
  checks.bias = true;
  const word = direction.toLowerCase(), sign = isBuy(direction) ? 1 : -1;

  // Zones (1h and 4h) that agree with the bias; 4h zones are preferred.
  const candidates = [];
  for (const [tf, candles, recent] of [['4h', closed4, 4], ['1h', closed1, 6]]) {
    for (const zone of distinctZones(findZones(candles))) {
      const state = zoneState(candles, zone, recent);
      if (state && state.direction === direction && state.priorTests <= SETTINGS.maxPriorTests) candidates.push({ tf, zone, ...state });
    }
  }
  candidates.sort((a, b) => (a.tf === b.tf ? 0 : a.tf === '4h' ? -1 : 1) || a.priorTests - b.priorTests || b.zone.formed - a.zone.formed);

  const swings15 = findSwings(closed15);
  const swings1 = findSwings(closed1);
  const lastClose1 = closed1.at(-1).close;
  const near = atr * SETTINGS.liquidityNearZoneAtr;

  // Sweep (15m): a wick through liquidity into the zone that closes back inside.
  let found = null;
  for (const cand of candidates) {
    const { zone } = cand;
    const levels = liquidityLevels(swings15, direction, atr);
    for (let i = closed15.length - 1; i >= Math.max(0, closed15.length - SETTINGS.sweepRecent) && !found; i--) {
      const c = closed15[i];
      const hits = levels.filter(l => l.index + SETTINGS.swing < i
        && (isBuy(direction) ? c.low < l.price && c.close > l.price : c.high > l.price && c.close < l.price)
        && (isBuy(direction) ? l.price <= zone.high + near * 0.25 && l.price >= zone.low - near : l.price >= zone.low - near * 0.25 && l.price <= zone.high + near)
        && (isBuy(direction) ? c.low <= zone.high : c.high >= zone.low));
      if (!hits.length) continue;
      const level = hits.find(h => h.equal) || hits[0];
      // A close back beyond the level afterwards, on 15m or 1h, makes it a breakout, not a sweep.
      const later = closed15.slice(i + 1);
      const broke = later.some(x => (isBuy(direction) ? x.close < level.price : x.close > level.price))
        || (isBuy(direction) ? lastClose1 < level.price : lastClose1 > level.price);
      if (!broke) found = { cand, index: i, level };
    }
    if (found) break;
  }
  checks.zone = candidates.length > 0;
  if (!candidates.length) return none(`The 4h points to a ${word}, but I see no valid supply or demand zone on the 1h or 4h to trade from.`, direction);
  if (!found) return none(`The 4h points to a ${word} and a zone exists, but I am waiting for a 15m liquidity sweep into it that closes back inside.`, direction);
  checks.sweep = true;

  const { cand, index: s, level } = found;
  const zone = cand.zone;
  const sweepCandle = closed15[s];

  // Confirmation (15m): a BOS against the sweep after it, and/or a rejection candle.
  const structure = liquidityLevels(swings15, isBuy(direction) ? 'SELL' : 'BUY', atr, SETTINGS.swing, s).at(-1);
  const bosIndex = structure ? closed15.findIndex((c, i) => i > s && (isBuy(direction) ? c.close > structure.price : c.close < structure.price)) : -1;
  const bos = bosIndex > -1;
  const rejection = wickShare(sweepCandle, direction) >= SETTINGS.rejectionWick && (isBuy(direction) ? sweepCandle.close > (sweepCandle.high + sweepCandle.low) / 2 : sweepCandle.close < (sweepCandle.high + sweepCandle.low) / 2);
  if (!bos && !rejection) return none('The sweep happened, but I am waiting for a 15m break of structure or a clear rejection candle.', direction);
  checks.confirm = true;

  // Entry on the retest of the BOS level, or at the zone edge.
  const edge = isBuy(direction) ? zone.high : zone.low;
  const entry = bos ? structure.price : edge;
  if (sign * (price - entry) < -atr * 0.1 && bos) return none('Price slipped back through the break of structure level, so I am skipping it.', direction);
  if (Math.abs(price - entry) > atr * SETTINGS.maxEntryAtr) return none('Price has already moved too far from the entry.', direction);

  // Stop beyond the sweep wick or the zone's far edge, whichever is farther.
  const buffer = atr * SETTINGS.stopBufferAtr;
  const farEdge = isBuy(direction) ? zone.low : zone.high;
  const extreme = isBuy(direction) ? Math.min(sweepCandle.low, farEdge) : Math.max(sweepCandle.high, farEdge);
  const stopLoss = extreme - sign * buffer;
  const risk = sign * (entry - stopLoss);
  if (risk <= 0) return none('The zone is no longer valid.', direction);
  if (risk > atr1 * SETTINGS.maxRiskAtr1h) return none(`The stop would be too wide (${(risk / atr1).toFixed(1)} ATR on the 1h), so I am skipping it.`, direction);
  if (sign * (price - stopLoss) <= 0) return none('Price has already gone through the stop.', direction);
  if (sign * (price - entry) >= risk) return none('Price has already run past the entry.', direction);

  // Target: the next opposing liquidity (swing or equal highs/lows, or an unbroken opposing zone).
  const ahead = [];
  for (const [candles, swings] of [[closed15, swings15], [closed1, swings1]]) {
    for (const sw of (isBuy(direction) ? swings.highs : swings.lows)) {
      if (sign * (sw.price - entry) > 0 && !candles.slice(sw.index + 1).some(c => (isBuy(direction) ? c.close > sw.price : c.close < sw.price))) ahead.push(sw.price);
    }
  }
  for (const z of findZones(closed15)) {
    if (z.type !== (isBuy(direction) ? 'supply' : 'demand')) continue;
    if (closed15.slice(z.formed + 1).some(c => (isBuy(direction) ? c.close > z.high : c.close < z.low))) continue;
    const e = isBuy(direction) ? z.low : z.high;
    if (sign * (e - entry) > 0) ahead.push(e);
  }
  const nearest = ahead.length ? Math.min(...ahead.map(p => Math.abs(p - entry))) : Infinity;
  const room = nearest / risk;
  if (room < SETTINGS.minRR) return none(`The next liquidity is only ${room.toFixed(1)}R away, below the 1:2 minimum.`, direction);
  checks.rr = true;
  const ratio = room >= 3 ? '1:3' : '1:2';
  const target1R = entry + sign * risk, target2R = entry + sign * risk * 2, target3R = entry + sign * risk * 3;

  // Grade: A+ has everything; B is missing one thing; more than that is no trade.
  const missing = [
    cand.priorTests > 0 && 'the zone has been tested before (not fresh)',
    !bos && 'no 15m break of structure',
    !rejection && 'no clear rejection candle',
  ].filter(Boolean);
  if (missing.length > 1) return none(`Too much is missing: ${missing.join(' and ')}.`, direction);
  const grade = missing.length ? 'B' : 'A+';

  const trendline = findTrendline(closed1, swings1, direction);
  const tags = [
    isBuy(direction) ? 'liq_sweep_ssl' : 'liq_sweep_bsl',
    cand.failed ? 'sd_zone_failed' : cand.priorTests === 0 ? 'sd_zone_fresh' : 'sd_zone_tested',
    bos && 'bos_15m', trendline && 'trendline', rejection && 'rejection', grade === 'A+' && 'a_plus',
  ].filter(Boolean);

  const zoneName = `${cand.zone.type === 'demand' ? 'Demand' : 'Supply'} zone ${cand.failed ? 'failed and flipped' : 'respected'} (${cand.tf})`;
  return {
    hasSetup: true, price, checks, direction, grade, confidence: grade === 'A+' ? 80 : 55, missing,
    entry, stopLoss, target1R, target2R, target3R, ratio,
    zoneKind: cand.failed ? 'failed' : 'respected', zoneType: cand.zone.type, zoneTf: cand.tf,
    zoneHigh: zone.high, zoneLow: zone.low, fresh: cand.priorTests === 0,
    liquidity: { price: level.price, kind: level.equal ? (isBuy(direction) ? 'equal lows' : 'equal highs') : (isBuy(direction) ? 'swing low' : 'swing high'), minutesAgo: (closed15.length - s) * 15 },
    confirmation: bos ? `15m break of structure at ${structure.price.toFixed(structure.price > 100 ? 2 : 5)}` : 'rejection candle',
    biasText: `${bias.direction === 'BUY' ? 'Uptrend' : 'Downtrend'}: 4h break of structure at ${bias.level.toFixed(bias.level > 100 ? 2 : 5)}`,
    tags,
    strategiesUsed: ['Liquidity sweep (15m)', zoneName, bos && 'Break of structure (15m)', trendline && 'Trendline (1h)', rejection && 'Rejection candle (15m)'].filter(Boolean),
  };
}

async function evaluateStrategies(symbol, name = symbol) {
  const [h4, h1, m15] = await Promise.all([
    getCandles(symbol, '4h', 120),
    getCandles(symbol, '1h', 200),
    getCandles(symbol, '15m', 300),
  ]);
  return analyze({ h4, h1, m15 }, name);
}

module.exports = { evaluateStrategies, analyze, blockedByClock, findSwings, findBOS, findTrendline, findZones };
