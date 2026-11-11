const { getZoneAnalysis } = require('./zones');
const { getFailedZoneSetup } = require('./failedZone');
const { getFVGSetup } = require('./fvg');
const { getLiquiditySweeps } = require('./liquidity');
const { getIndicators } = require('./indicators');

const MISSED_MOVE_PCT = 40;

const INSTRUMENT_PARAMS = {
  'XAU/USD': {
    maxAtrMult: 2.2,
    maxPctFallback: 1.2,
    rsiBuyMax: 72,
    rsiSellMin: 28,
    minAdx: 16,
    allowRange: true,
  },
  'GBP/USD': {
    maxAtrMult: 1.6,
    maxPctFallback: 0.6,
    rsiBuyMax: 68,
    rsiSellMin: 32,
    minAdx: 18,
    allowRange: false,
  },
};

function getParams(symbol) {
  return INSTRUMENT_PARAMS[symbol] || {
    maxAtrMult: 1.8,
    maxPctFallback: 1.0,
    rsiBuyMax: 70,
    rsiSellMin: 30,
    minAdx: 18,
    allowRange: false,
  };
}

function checkTrend(direction, price, sma20, sma50) {
  if (sma50 == null || sma20 == null || price == null) return false;
  if (direction === 'BUY') return price > sma20 && sma20 > sma50;
  return price < sma20 && sma20 < sma50;
}

function checkRSI(direction, rsi14, params) {
  if (rsi14 == null) return { ok: false, reason: `RSI unavailable` };
  if (direction === 'BUY' && rsi14 > params.rsiBuyMax) {
    return { ok: false, reason: `RSI ${rsi14.toFixed(1)} above BUY ceiling ${params.rsiBuyMax}` };
  }
  if (direction === 'SELL' && rsi14 < params.rsiSellMin) {
    return { ok: false, reason: `RSI ${rsi14.toFixed(1)} below SELL floor ${params.rsiSellMin}` };
  }
  return { ok: true, reason: null };
}

function checkMTF(direction, htf) {
  if (!htf || !htf.trend) return { ok: true, reason: '4h trend unavailable (not blocking)' };
  if (htf.trend === 'NEUTRAL') return { ok: true, reason: '4h trend neutral' };
  if (htf.trend !== direction) {
    return { ok: false, reason: `4h trend ${htf.trend} conflicts with ${direction}` };
  }
  return { ok: true, reason: `4h trend aligned (${htf.trend})` };
}

function checkRegime(regime, adx14, params) {
  if (adx14 == null) return { ok: true, reason: 'ADX unavailable (not blocking)' };
  if (regime === 'range' && !params.allowRange && adx14 < params.minAdx) {
    return { ok: false, reason: `Range regime (ADX ${adx14.toFixed(1)} < ${params.minAdx})` };
  }
  return { ok: true, reason: `Regime ${regime || 'unknown'} (ADX ${adx14.toFixed(1)})` };
}

function evaluateFreshness(direction, currentPrice, entry, target2R, ind, params) {
  const isBuy = direction === 'BUY';
  const reward = Math.abs(target2R - entry);
  const distancePct = Math.abs(entry - currentPrice) / currentPrice * 100;
  const atrPct = ind && ind.atr14 ? (ind.atr14 / currentPrice) * 100 : null;
  const maxDistancePct = atrPct != null ? atrPct * params.maxAtrMult : params.maxPctFallback;

  const progressPct = isBuy
    ? (currentPrice - entry) / reward * 100
    : (entry - currentPrice) / reward * 100;

  if (distancePct > maxDistancePct) {
    return {
      fresh: false,
      reason: 'too_far',
      message: `Entry ${entry} is ${distancePct.toFixed(2)}% away (limit ${maxDistancePct.toFixed(2)}%, ATR-scaled) — too far to be actionable.`,
      distancePct,
      progressPct,
      maxDistancePct,
    };
  }

  const blownThrough = isBuy ? currentPrice >= target2R : currentPrice <= target2R;
  if (blownThrough) {
    return {
      fresh: false,
      reason: 'blown_through',
      message: `Price ${currentPrice} already reached target ${target2R} — setup is dead.`,
      distancePct,
      progressPct,
      maxDistancePct,
    };
  }

  const entryAlreadyPassed = isBuy ? currentPrice > entry : currentPrice < entry;

  if (entryAlreadyPassed && progressPct >= MISSED_MOVE_PCT) {
    return {
      fresh: false,
      reason: 'missed_move',
      message: `Price ${currentPrice} is already ${Math.round(progressPct)}% of the way to target ${target2R} — entry ${entry} is gone.`,
      distancePct,
      progressPct,
      maxDistancePct,
    };
  }

  if (entryAlreadyPassed) {
    return {
      fresh: false,
      reason: 'entry_passed',
      message: `Price ${currentPrice} has already moved past entry ${entry} (${distancePct.toFixed(2)}% away). Setup already triggered without you.`,
      distancePct,
      progressPct,
      maxDistancePct,
    };
  }

  return { fresh: true, reason: 'fresh', message: '', distancePct, progressPct, maxDistancePct };
}

async function evaluateStrategies(symbol, name = symbol) {
  const params = getParams(symbol);
  const ind = await getIndicators(symbol);
  const diagnostics = [];

  if (!ind.rsi14 || ind.sma50 == null || ind.sma20 == null) {
    const msg = `${name}: insufficient history/indicators (need SMA20/SMA50/RSI14).`;
    diagnostics.push({ stage: 'data', ok: false, reason: msg });
    return { hasSetup: false, message: msg, diagnostics, indicators: ind, params };
  }

  diagnostics.push({ stage: 'regime', ok: true, reason: `ADX ${ind.adx14 != null ? ind.adx14.toFixed(1) : 'n/a'}, regime ${ind.regime || 'unknown'}` });
  diagnostics.push({ stage: 'htf', ok: true, reason: ind.htf && ind.htf.trend ? `4h trend ${ind.htf.trend}` : '4h trend unavailable' });

  const [zone, failedZone, fvg, liquidity] = await Promise.all([
    getZoneAnalysis(symbol).catch((e) => ({ hasSetup: false, error: e.message })),
    getFailedZoneSetup(symbol).catch((e) => ({ hasSetup: false, error: e.message })),
    getFVGSetup(symbol).catch((e) => ({ hasGap: false, error: e.message })),
    getLiquiditySweeps(symbol).catch((e) => ({ hasSweep: false, error: e.message })),
  ]);

  const candidates = [];
  const rejected = [];

  if (zone.hasSetup) candidates.push({ name: 'Supply/Demand Zone', direction: zone.direction, data: zone });
  else rejected.push({ name: 'Supply/Demand Zone', reason: zone.message || 'no setup' });

  if (failedZone.hasSetup) candidates.push({ name: 'Failed Zone (reclaim)', direction: failedZone.direction, data: failedZone });
  else rejected.push({ name: 'Failed Zone (reclaim)', reason: failedZone.message || 'no setup' });

  if (fvg.hasGap) {
    const fvgDirection = fvg.type === 'bullish' ? 'BUY' : 'SELL';
    candidates.push({ name: 'Fair Value Gap', direction: fvgDirection, data: fvg });
  } else {
    rejected.push({ name: 'Fair Value Gap', reason: fvg.message || 'no gap' });
  }

  const fired = [];
  for (const c of candidates) {
    if (!checkTrend(c.direction, ind.price, ind.sma20, ind.sma50)) {
      rejected.push({ name: c.name, direction: c.direction, reason: '1h trend gate failed (SMA20/SMA50 stack)' });
      continue;
    }
    const rsiCheck = checkRSI(c.direction, ind.rsi14, params);
    if (!rsiCheck.ok) {
      rejected.push({ name: c.name, direction: c.direction, reason: rsiCheck.reason });
      continue;
    }
    const mtfCheck = checkMTF(c.direction, ind.htf);
    if (!mtfCheck.ok) {
      rejected.push({ name: c.name, direction: c.direction, reason: mtfCheck.reason });
      continue;
    }
    const regimeCheck = checkRegime(ind.regime, ind.adx14, params);
    if (!regimeCheck.ok) {
      rejected.push({ name: c.name, direction: c.direction, reason: regimeCheck.reason });
      continue;
    }
    diagnostics.push({ stage: 'filters', strategy: c.name, direction: c.direction, ok: true, reason: `RSI ok, ${mtfCheck.reason}, ${regimeCheck.reason}` });
    fired.push(c);
  }

  if (fired.length === 0) {
    const msg = `${name}: no confirmed setup. Rejections: ${rejected.map(r => `${r.name}${r.direction ? `(${r.direction})` : ''}: ${r.reason}`).join(' | ') || 'none'}`;
    return {
      hasSetup: false,
      message: msg,
      diagnostics,
      rejected,
      indicators: ind,
      params,
    };
  }

  const directions = new Set(fired.map(f => f.direction));
  if (directions.size > 1) {
    const msg = `${name}: conflicting signals — ${fired.map(f => `${f.name} ${f.direction}`).join(', ')}.`;
    diagnostics.push({ stage: 'conflict', ok: false, reason: msg });
    return { hasSetup: false, message: msg, diagnostics, rejected, indicators: ind, params };
  }

  const direction = fired[0].direction;
  const strategyNames = fired.map(f => f.name);

  const sweepAligns = liquidity.hasSweep && liquidity.sweeps.some(s => {
    const sweepDirection = s.type.includes('bearish') ? 'SELL' : 'BUY';
    return sweepDirection === direction;
  });

  let baseGrade = fired.length >= 3 ? 'A+' : fired.length === 2 ? 'A' : 'B';
  if (sweepAligns && baseGrade === 'B') baseGrade = 'A';
  else if (sweepAligns && baseGrade === 'A') baseGrade = 'A+';

  let entry, stopLoss;
  const zoneFired = fired.find(f => f.name === 'Supply/Demand Zone');
  const failedZoneFired = fired.find(f => f.name === 'Failed Zone (reclaim)');
  const fvgFired = fired.find(f => f.name === 'Fair Value Gap');

  if (zoneFired) {
    entry = zoneFired.data.entry;
    stopLoss = zoneFired.data.stopLoss;
  } else if (failedZoneFired) {
    entry = failedZoneFired.data.reclaimClose;
    stopLoss = failedZoneFired.data.failedLevel;
  } else if (fvgFired) {
    entry = direction === 'BUY' ? fvgFired.data.gapHigh : fvgFired.data.gapLow;
    stopLoss = direction === 'BUY' ? fvgFired.data.gapLow : fvgFired.data.gapHigh;
  }

  const risk = Math.abs(entry - stopLoss);
  const target2R = direction === 'BUY' ? entry + risk * 2 : entry - risk * 2;
  const target3R = direction === 'BUY' ? entry + risk * 3 : entry - risk * 3;

  const freshness = evaluateFreshness(direction, ind.price, entry, target2R, ind, params);
  diagnostics.push({ stage: 'freshness', ok: freshness.fresh, reason: freshness.reason, distancePct: freshness.distancePct, maxDistancePct: freshness.maxDistancePct });

  const result = {
    direction,
    grade: baseGrade,
    strategiesUsed: strategyNames,
    strategyCount: fired.length,
    liquiditySweepSupport: sweepAligns,
    entry,
    stopLoss,
    target2R,
    target3R,
    indicators: ind,
    freshness,
    diagnostics,
    rejected,
    params,
    rawStrategyData: { zone, failedZone, fvg, liquidity },
  };

  if (!freshness.fresh) {
    return { hasSetup: false, stale: freshness.reason, message: `${name}: ${freshness.message}`, ...result };
  }

  return { hasSetup: true, ...result };
}

module.exports = { evaluateStrategies, evaluateFreshness, getParams };
