// Ren day-trading playbook ("intraday"): 4h and 1h give the bias, the 15m chart gives the entry, every trade is closed the same day.
// Two setups, both built on the 15m break of structure that the backtests say must be present:
//   sweep    : a 15m candle takes the Asian-session high/low or the previous day's high/low and closes back inside (a liquidity
//              grab), then a 15m candle breaks the last swing the other way. Entry after the break, stop beyond the sweep.
//   pullback : the 1h structure is up (or down), the 15m pulls back, then breaks the last lower high (higher low) in the
//              direction of the trend. Entry after the break, stop beyond the pullback extreme.
// Signals only inside the London and New York hours (UTC). Nothing here places an order: Ren still only suggests.
// This module is RESEARCH until the backtests and the unseen-period test support it; it is not wired into the live brain.
const { findSwings } = require('./strategies');

const DEFAULTS = {
  setups: ['model'],                // 'model' (4h zone -> 1h BOS -> 15m confirmation -> entry at the created order block/FVG) | 'zone' | 'sweep' | 'pullback'
  modelTrend: false,                // true: the 1h structure must already run in the trade direction (BOS = your direction), so the 15m break is a pullback ending
  modelTarget: 'fixed',             // 'fixed' (2R) | 'liquidity' (nearest old 1h swing high/low that is 2R to maxTargetR away)
  maxTargetR: 6,
  modelStop: 'origin',              // 'origin' (beyond the start of the 15m move) | 'zone' (also beyond the 4h zone's far edge)
  modelH1Window: 16, modelM15Window: 12, modelTouchBars: 24,                 // 'zone' (supply/demand zones and order blocks, the rule) | 'sweep' | 'pullback' (older experiments)
  zoneTf: ['h1', 'h4'], zoneRecent: 3, zoneLookback: { h1: 200, h4: 100 },
  startHour: 7, endHour: 16,        // UTC: signals only from 07:00 to 16:00 (London and New York)
  lastEntryHour: 15.5,
  sweepLookback: 10,                // the sweep candle may be at most this many 15m bars old
  bosWindow: 8,                     // the break of structure must be at most this many bars old
  minSweepAtr: 0.05,                // wick beyond the level, in 15m ATR
  bias: 'h1',                       // 'off' | 'h1' | 'h4': the sweep setup must agree with this structure; 'pullback' always needs one ('h1' unless 'h4')
  stopBufferAtr: 0.15,              // beyond the stop reference, in 15m ATR
  minRiskAtr: 0.6, maxRiskAtr: 3.0, // stop size window, in 15m ATR (day-trading stops stay small)
  maxEntryAtr: 1.5,                 // price may be this far (15m ATR) from the entry
  entryMode: 'market',              // 'market' (enter at the signal) | 'retest' (limit at the broken swing)
  pullbackMinAtr: 1.0, pullbackLookback: 40,
};

// Supply/demand zones on one timeframe (same detector as the main engine), the tightest of each overlapping group.
function zonesOf(candles, findZones) {
  const raw = findZones(candles), kept = [];
  for (const z of raw) { const tw = kept.find(k => k.type === z.type && Math.abs(k.formed - z.formed) <= 8 && k.low <= z.high && k.high >= z.low);
    if (!tw) kept.push(z); else if (z.high - z.low < tw.high - tw.low) kept[kept.indexOf(tw)] = z; }
  return kept;
}
// A zone fails when a candle closes beyond its far edge; it then flips (failed demand = supply). Closing back across cancels the failure.
function zoneDirection(candles, z) {
  const demand = z.type === 'demand'; let broken = -1;
  for (let i = z.formed + 1; i < candles.length; i++) { const c = candles[i];
    if (broken < 0) { if (demand ? c.close < z.low : c.close > z.high) broken = i; } else if (demand ? c.close > z.high : c.close < z.low) return null; }
  return { failed: broken >= 0, direction: demand === (broken < 0) ? 'BUY' : 'SELL' };
}

const day = t => Math.floor(t / 86400);
const atrOf = c => { const n = 14; if (c.length < n + 1) return 0; let a = 0; for (let i = 1; i <= n; i++) a += Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close)) / n;
  for (let i = n + 1; i < c.length; i++) a = (a * (n - 1) + Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close))) / n; return a; };

function structureOf(candles) {
  const s = findSwings(candles, 2); const h = s.highs.slice(-2), l = s.lows.slice(-2);
  if (h.length < 2 || l.length < 2) return 'range';
  if (h[1].price > h[0].price && l[1].price > l[0].price) return 'bullish';
  if (h[1].price < h[0].price && l[1].price < l[0].price) return 'bearish';
  return 'range';
}

function analyze({ h4, h1, m15 }, name = 'Market', now = new Date(), opts = {}) {
  const C = { ...DEFAULTS, ...((opts.config && opts.config.intraday) || {}) };
  const events = []; const diag = { momentum: {}, candidates: {}, events };
  const closed = m15.slice(0, -1), closed1 = h1.slice(0, -1), closed4 = h4.slice(0, -1);
  const none = why => ({ hasSetup: false, diag, message: `No setup on ${name}. ${why}` });
  if (closed.length < 120 || !closed.at(-1).t) return none('Not enough 15m candles.');
  const n = closed.length, last = closed[n - 1], price = last.close, closeT = last.t + 900;
  const hour = (closeT % 86400) / 3600;
  if (hour < C.startHour || hour >= C.endHour) return none('Outside the London and New York hours.');
  if (hour >= C.lastEntryHour) return none('Too late in the session for a new entry.');
  const atr = atrOf(closed.slice(-80)), atr1 = atrOf(closed1.slice(-60));
  if (!atr) return none('No volatility reading.');
  const bias = { h1: structureOf(closed1.slice(-120)), h4: structureOf(closed4.slice(-80)) };
  const biasDir = C.bias === 'off' ? null : bias[C.bias];
  const agrees = dir => C.bias === 'off' || (biasDir === (dir === 'BUY' ? 'bullish' : 'bearish'));

  // Key levels of the current UTC day
  const today = day(closeT - 1), prevDays = [...new Set(closed.map(c => day(c.t)))].filter(d => d < today).sort((a, b) => b - a);
  const asian = closed.filter(c => day(c.t) === today && (c.t % 86400) < 7 * 3600), prev = prevDays.length ? closed.filter(c => day(c.t) === prevDays[0]) : [];
  const levels = [];
  if (asian.length >= 8) levels.push({ k: 'asianHigh', price: Math.max(...asian.map(c => c.high)), side: 'SELL' }, { k: 'asianLow', price: Math.min(...asian.map(c => c.low)), side: 'BUY' });
  if (prev.length >= 40) levels.push({ k: 'prevDayHigh', price: Math.max(...prev.map(c => c.high)), side: 'SELL' }, { k: 'prevDayLow', price: Math.min(...prev.map(c => c.low)), side: 'BUY' });

  const cands = [];
  const consider = (category, dir, stamp, key, entryRef, stopRef, bosAge, retest, tgt) => {
    const sign = dir === 'BUY' ? 1 : -1;
    const id = `${category}:${dir}:${stamp}`, push = (stage, extra) => events.push({ id, stage, category, direction: dir, m15: true, ...extra });
    const buffer = atr * C.stopBufferAtr, stop = stopRef - sign * buffer, entry = (retest || C.entryMode === 'retest') ? entryRef : price;
    const oppId = `${category}:${dir}:${key}:${stamp}`;
    push('geometry', { geo: { entry, stop, price, atr15: atr, atr1h: atr1, confirmType: 'bos', location: '-', structure: bias.h1, oppId } });
    const risk = sign * (entry - stop);
    if (Math.abs(price - entry) > atr * C.maxEntryAtr) { push('too_far'); return; }
    if (risk < atr * C.minRiskAtr || sign * (price - stop) <= 0) { push('stop_not_valid'); return; }
    if (risk > atr * C.maxRiskAtr) { push('stop_too_wide'); return; }
    if (tgt != null && (sign * (tgt - entry) < 2 * risk || sign * (tgt - entry) > C.maxTargetR * risk)) { push(sign * (tgt - entry) < 2 * risk ? 'rr_too_low' : 'target_too_far'); return; }
    push('qualified');
    cands.push({ category, dir, id, oppId, entry, stop, risk, key, bosAge, tgt });
  };

  // Setup 1: session liquidity sweep, then a 15m break of structure
  if (C.setups.includes('sweep')) for (const dir of ['SELL', 'BUY']) {
    if (!agrees(dir)) continue; const sign = dir === 'BUY' ? 1 : -1;
    for (const lv of levels.filter(l => l.side === dir)) {
      for (let j = n - 1; j >= Math.max(5, n - C.sweepLookback); j--) {
        const c = closed[j];
        const swept = dir === 'SELL' ? c.high > lv.price + C.minSweepAtr * atr && c.close < lv.price : c.low < lv.price - C.minSweepAtr * atr && c.close > lv.price;
        if (!swept) continue;
        if (closed.slice(j + 1).some(x => (dir === 'SELL' ? x.close > lv.price : x.close < lv.price))) break;     // broke out instead: not a sweep
        const sw = findSwings(closed.slice(0, j + 1), 2), ref = (dir === 'SELL' ? sw.lows : sw.highs).filter(s => s.index <= j - 2).at(-1);
        if (!ref) break;
        let k = -1; for (let q = j + 1; q < n; q++) if (dir === 'SELL' ? closed[q].close < ref.price : closed[q].close > ref.price) { k = q; break; }
        if (k < 0 || n - 1 - k > C.bosWindow) break;
        const extreme = dir === 'SELL' ? Math.max(...closed.slice(j).map(x => x.high)) : Math.min(...closed.slice(j).map(x => x.low));
        consider('intraday-sweep', dir, closed[j].t, lv.k, ref.price, extreme, n - 1 - k); break;
      }
    }
  }
  // Setup 2: pullback in the direction of the 1h (or 4h) structure, then a 15m break of structure
  if (C.setups.includes('pullback')) for (const dir of ['BUY', 'SELL']) {
    const want = dir === 'BUY' ? 'bullish' : 'bearish', st = C.bias === 'h4' ? bias.h4 : bias.h1; if (st !== want) continue;
    const win = closed.slice(-C.pullbackLookback), off = n - win.length, sw = findSwings(win, 2);
    const legs = dir === 'BUY' ? sw.highs : sw.lows, pulls = dir === 'BUY' ? sw.lows : sw.highs; if (!legs.length) continue;
    const H = legs.at(-1), P = pulls.filter(s => s.index > H.index).at(-1); if (!P) continue;
    const depth = dir === 'BUY' ? H.price - P.price : P.price - H.price; if (depth < C.pullbackMinAtr * atr) continue;
    const mid = legs.filter(s => s.index > H.index && s.index < P.index).at(-1);   // a lower high (higher low) inside the pullback, if any
    const level = mid ? mid.price : H.price;
    let k = -1; for (let q = P.index + 1; q < win.length; q++) if (dir === 'BUY' ? win[q].close > level : win[q].close < level) { k = q; break; }
    if (k < 0 || win.length - 1 - k > C.bosWindow) continue;
    consider('intraday-pullback', dir, win[P.index].t, 'pullback', level, P.price, win.length - 1 - k);
  }
  // Setup 4 (Yorn's model): 4h supply/demand zone -> 1h break of structure away from it -> 15m confirmation (15m BOS) -> limit entry
  // at the order block or fair value gap created by that 15m move. Stop beyond the origin of the move.
  if (C.setups.includes('model')) {
    const { findZones } = require('./strategies'), src4 = closed4.slice(-100), h1w = closed1.slice(-140);
    if (src4.length >= 40 && h1w.length >= 60) {
      const sw1 = findSwings(h1w, 2), seen = new Set();
      for (const z of zonesOf(src4, findZones)) {
        const zd = zoneDirection(src4, z); if (!zd) continue; const dir = zd.direction, sign = dir === 'BUY' ? 1 : -1, buy = dir === 'BUY';
        if (h1w.at(-1).t <= src4[z.formed].t + 14400) continue;
        let touch = -1; for (let i = h1w.length - 1; i >= Math.max(0, h1w.length - C.modelTouchBars); i--) if (h1w[i].low <= z.high && h1w[i].high >= z.low) { touch = i; break; }
        if (touch < 1) continue;
        const refs = (buy ? sw1.highs : sw1.lows).filter(s => s.index < touch); if (!refs.length) continue; const ref1 = refs.at(-1);
        let bos = -1; for (let i = touch; i < h1w.length; i++) if (buy ? h1w[i].close > ref1.price : h1w[i].close < ref1.price) { bos = i; break; }
        if (bos < 0 || h1w.length - 1 - bos > C.modelH1Window) continue;
        const far = buy ? z.low : z.high; if (h1w.slice(touch).some(c => sign * (c.close - far) < 0)) continue;       // zone must hold
        // 15m: the move after the zone touch
        const tTouch = h1w[touch].t, first = closed.findIndex(c => c.t >= h1w[Math.max(0, touch - 8)].t); if (first < 0) continue;
        const seg = closed.slice(first), extremeIdx = seg.reduce((b, c, i) => c.t < tTouch ? b : b < 0 || (buy ? c.low < seg[b].low : c.high > seg[b].high) ? i : b, -1);
        if (extremeIdx < 0) continue;
        const lo = extremeIdx; if (seg.length - 1 - lo < 3) continue;
        const sw15 = findSwings(seg, 2), pre = (buy ? sw15.highs : sw15.lows).filter(s => s.index < lo); if (!pre.length) continue; const ref15 = pre.at(-1);
        let k = -1; for (let i = lo + 1; i < seg.length; i++) if (buy ? seg[i].close > ref15.price : seg[i].close < ref15.price) { k = i; break; }
        if (k < 0 || seg.length - 1 - k > C.modelM15Window || seg[k].t < h1w[bos].t) continue;
        const poi = [];
        for (let j = lo + 1; j < k; j++) { const g = buy ? seg[j + 1].low > seg[j - 1].high : seg[j + 1].high < seg[j - 1].low; if (g) poi.push({ kind: 'fvg', near: buy ? seg[j + 1].low : seg[j + 1].high }); }
        for (let j = k - 1; j >= Math.max(0, lo - 2); j--) if (buy ? seg[j].close < seg[j].open : seg[j].close > seg[j].open) { poi.push({ kind: 'ob', near: buy ? seg[j].high : seg[j].low }); break; }
        const usable = poi.filter(p => sign * (price - p.near) > 0).sort((a, b) => sign * (a.near - b.near)); if (!usable.length) continue;
        const pick = usable.at(-1);                                                          // the one closest to price
        const stopRef = C.modelStop === 'zone' ? (buy ? Math.min(seg[lo].low, z.low) : Math.max(seg[lo].high, z.high)) : (buy ? seg[lo].low : seg[lo].high), sig = `${dir}${Math.round(pick.near * 1e4)}`; if (seen.has(sig)) continue; seen.add(sig);
        if (C.modelTrend && bias.h1 !== (buy ? 'bullish' : 'bearish')) continue;
        let tgt; if (C.modelTarget === 'liquidity') { const rk = Math.abs(pick.near - (stopRef - sign * atr * C.stopBufferAtr)); const pool = (buy ? sw1.highs : sw1.lows).map(x => x.price).filter(p => sign * (p - pick.near) >= 2 * rk).sort((a, b) => sign * (a - b)); if (!pool.length) tgt = pick.near + sign * 1e9; else tgt = pool[0]; }
        consider('intraday-model', dir, seg[k].t, `${pick.kind}`, pick.near, stopRef, seg.length - 1 - k, true, tgt);
      }
    }
  }
  // Setup 3 (the rule): price comes back into a 4h/1h supply or demand zone, the 15m wicks into it and a 15m candle closes away from it.
  if (C.setups.includes('zone')) {
    const { findZones } = require('./strategies'), recent = closed.slice(-C.zoneRecent), seen = new Set();
    for (const tf of C.zoneTf) {
      const src = (tf === 'h1' ? closed1 : closed4).slice(-C.zoneLookback[tf]); if (src.length < 40) continue;
      for (const z of zonesOf(src, findZones)) {
        const zd = zoneDirection(src, z); if (!zd) continue; const dir = zd.direction, sign = dir === 'BUY' ? 1 : -1;
        const near = dir === 'BUY' ? z.high : z.low, far = dir === 'BUY' ? z.low : z.high;
        if (closed.at(-1).t <= src[z.formed].t + (tf === 'h1' ? 3600 : 14400)) continue;
        const touch = recent.filter(c => c.low <= z.high && c.high >= z.low); if (!touch.length) continue;
        const lastBar = closed.at(-1);
        if (!(sign * (lastBar.close - lastBar.open) > 0 && sign * (lastBar.close - near) > 0)) continue;       // closes away from the zone, in the trade direction
        if (recent.some(c => sign * (c.close - far) < 0)) continue;                                           // no close through the far edge
        const extreme = dir === 'BUY' ? Math.min(...touch.map(c => c.low)) : Math.max(...touch.map(c => c.high));
        const key = `${tf}${z.type}${z.formed}`; if (seen.has(`${dir}${Math.round(near * 1e4)}`)) continue; seen.add(`${dir}${Math.round(near * 1e4)}`);
        consider(`intraday-zone-${tf}`, dir, src[z.formed].t, key, price, Math.abs(extreme - far) < 1e-9 ? extreme : extreme, 0);
      }
    }
  }
  if (!cands.length) return none('No intraday setup yet.');
  const c = cands[0], sign = c.dir === 'BUY' ? 1 : -1;
  return {
    hasSetup: true, direction: c.dir, category: c.category, grade: 'B', confidence: 55, price,
    entry: c.entry, stopLoss: c.stop, target2R: c.tgt != null ? c.tgt : c.entry + sign * 2 * c.risk, target3R: c.entry + sign * 3 * c.risk, ratio: c.tgt != null ? `1:${Math.round(Math.abs(c.tgt - c.entry) / c.risk * 10) / 10}` : '1:2',
    opportunityId: c.oppId, missing: [], signals: {}, diag,
    audit: { candidateId: c.id, atr15: atr, atr1h: atr1, riskAtr15: c.risk / atr, riskAtr1h: atr1 ? c.risk / atr1 : null, confirmType: 'bos', priceVsEntryAtr15: sign * (price - c.entry) / atr, bosAgeBars15: c.bosAge, location: '-', structure: bias.h1, missing: [], level: c.key },
    message: `${c.dir} (${c.category}) on ${name}: stop ${c.stop.toFixed(5)}, entry ${c.entry.toFixed(5)}.`,
  };
}

module.exports = { analyze, DEFAULTS, structureOf };
