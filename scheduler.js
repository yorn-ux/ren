const { getTradeRecommendation } = require('./brain');
const { checkOpenTrades, checkPendingOutcomes, expireStalePending } = require('./outcomes');
const { checkEntryAlerts } = require('./entryAlerts');
const { cleanupRejectedTrades, cleanupStalePendingTrades } = require('./cleanup');
const watchlist = require('./watchlist');
const { listUsers } = require('./auth');
const { notifyEach } = require('./push');
const { announceGradeReviews } = require('./gradeAlerts');
const { getMarketStatus } = require('./market_hours');
const { updateReviews } = require('./tradeReview');
const donchian = require('./donchianLive');

const SCAN_GAP_MS = 14 * 60 * 1000;
let scanInProgress = false;
let lastScanAt = 0;

// Timers, the keep-alive "tick" and manual scans can all ask for a scan. Only one runs per 14 minutes,
// and nothing runs while both markets are shut, so a sleeping database is not woken for nothing.
async function runScanIfDue() {
  if (Date.now() - lastScanAt < SCAN_GAP_MS) return false;
  await runScan();
  return true;
}

// force: a manual scan from the dashboard runs even when markets are closed.
async function runScan(force = false) {
  if (scanInProgress) {
    console.log('Scan already in progress, skipping this trigger.');
    return;
  }
  if (!force && !watchlist.some(a => getMarketStatus(a.symbol).open)) {
    lastScanAt = Date.now();
    console.log('Markets closed. Skipping this scan.');
    return;
  }
  scanInProgress = true;
  lastScanAt = Date.now();

  try {
    console.log(`\n--- Scan started: ${new Date().toLocaleTimeString()} ---`);

    // 0. Follow every suggestion and say why it won or lost. Runs before any clean-up.
    try {
      const reviews = await updateReviews();
      if (reviews.length) await notifyEach(reviews, 'outcomes', 'Why it won or lost', '/#trades');
    } catch (err) {
      console.log('Trade review failed:', err.message);
    }

    // Donchian trades: close the ones whose stop or channel exit was reached, then learn from the results.
    try {
      const { closed, expired, change } = await donchian.update();
      if (closed.length) {
        await notifyEach(closed, 'outcomes', 'Close this trade', '/#trades');
        try { await announceGradeReviews(closed.map(o => o.userId)); } catch (e) { console.log('Grade review check failed:', e.message); }
      }
      if (expired.length) await notifyEach(expired, 'outcomes', 'Setup expired', '/#trades');
      if (change) {
        console.log(change);
        await notifyEach((await listUsers()).map(u => ({ userId: u.id, text: change })), 'outcomes', 'Ren changed her rules', '/#journal');
      }
    } catch (err) {
      console.log('Donchian update failed:', err.message);
    }

    // 1. Check approved/open trades for real TP/SL hits
    try {
      const outcomes = await checkOpenTrades();
      if (outcomes.length > 0) {
        const lines = outcomes.map(o => ({ userId: o.userId, text: `${o.name} ${o.ratio} ${o.outcome === 'hit_tp' ? 'hit target' : o.outcome === 'expired' ? 'never reached its entry, so it was not taken' : 'hit stop'}` }));
        console.log('Outcomes (approved trades):', lines.map(l => l.text).join('. '));
        await notifyEach(lines, 'outcomes', 'Trade result', '/#trades');
        try { await announceGradeReviews(outcomes.map(o => o.userId)); } catch (e) { console.log('Grade review check failed:', e.message); }
      } else {
        console.log('No approved trades closed this scan.');
      }
    } catch (err) {
      console.log('Outcome check failed:', err.message);
    }

    // 2. Expire stale pending trades BEFORE checking pending outcomes.
    //    Kills anything that drifted too far or ran past target so it stops
    //    cluttering pending and blocking fresh analysis of the same symbol.
    try {
      const expired = await expireStalePending();
      if (expired.length > 0) {
        const lines = expired.map(e => ({ userId: e.userId, text: `${e.name} ${e.direction} entry ${e.entry} @ ${e.price} (${e.reason})` }));
        console.log('Stale pending expired:', lines.map(l => l.text).join('. '));
        await notifyEach(lines, 'outcomes', 'Setup expired', '/#trades');
      } else {
        console.log('No stale pending trades to expire.');
      }
    } catch (err) {
      console.log('Stale expiration failed:', err.message);
    }

    // 3. Check remaining live pending trades for missed TP/SL.
    //    Runs after expiration, so nothing double-flags.
    try {
      const pendingOutcomes = await checkPendingOutcomes();
      if (pendingOutcomes.length > 0) {
        const lines = pendingOutcomes.map(o => ({ userId: o.userId, text: `${o.name} would have ${o.outcome === 'missed_tp' ? 'hit target' : 'hit stop'} (never approved)` }));
        console.log('Pending outcomes:', lines.map(l => l.text).join('. '));
        await notifyEach(lines, 'outcomes', 'Missed setup', '/#trades');
      } else {
        console.log('No pending (unapproved) trades resolved this scan.');
      }
    } catch (err) {
      console.log('Pending outcome check failed:', err.message);
    }

    // 4. Entry alerts — notify when pending trades approach their entry
    try {
      const entryHits = await checkEntryAlerts();
      if (entryHits.length > 0) {
        console.log('Entry alerts sent:', entryHits.map(e => e.name).join(', '));
      }
    } catch (err) {
      console.log('Entry alert check failed:', err.message);
    }

    // 5. Cleanup — rejected trades past retention
    try {
      const rejectedDeleted = await cleanupRejectedTrades();
      if (rejectedDeleted > 0) {
        console.log(`Cleaned up ${rejectedDeleted} rejected trade(s) past 24h retention.`);
      }
    } catch (err) {
      console.log('Rejected-trade cleanup failed:', err.message);
    }

    // 6. Cleanup — leftover stale pending (belt + suspenders, in case #2
    //    didn't catch something due to market being closed)
    try {
      const staleResult = await cleanupStalePendingTrades();
      if (staleResult.deletedCount > 0) {
        console.log(`Removed ${staleResult.deletedCount} genuinely stale pending trade(s): ${staleResult.deletedNames.join(', ')}`);
      }
    } catch (err) {
      console.log('Stale-pending cleanup failed:', err.message);
    }

    // 7. Scan watchlist for fresh setups
    // The rules are the same for everyone, but each account gets its own setups to
    // approve. Candles are cached, so extra accounts cost no extra price requests.
    const actionable = [];

    for (const user of await listUsers())
    for (const asset of watchlist) {
      try {
        const result = await getTradeRecommendation(user.id, asset.symbol, asset.name);
        if (result.hasSetup) {
          console.log(`${asset.name} (${user.username}): ${result.ratio === 'trail' ? 'breakout setup' : `${result.ratio} setup, confidence ${result.confidence}`}`);
          actionable.push({ userId: user.id, text: `${asset.name} ${result.direction || ''} ${result.ratio === 'trail' ? 'breakout' : result.ratio} setup, entry ${result.entry}`.replace('  ', ' ') });
        } else if (result.stale) {
          console.log(`${asset.name}: stale (${result.stale})`);
        } else if (result.duplicateBlocked) {
          console.log(`${asset.name}: duplicate blocked (${result.existingPosition?.progressPercent}% to target)`);
        } else if (result.marketClosed) {
          console.log(`${asset.name}: market closed`);
        } else {
          console.log(`${asset.name}: no setup detected`);
        }
      } catch (err) {
        console.log(`${asset.name}: failed (${err.message})`);
      }
    }

    if (actionable.length > 0) {
      await notifyEach(actionable, 'setups', 'New setup to approve', '/#trades');
    } else {
      console.log('No actionable setups this scan. Staying quiet.');
    }

    console.log(`--- Scan finished: ${new Date().toLocaleTimeString()} ---`);
  } finally {
    scanInProgress = false;
  }
}

function startScheduler() {
  runScanIfDue().catch(err => console.error('Scan error:', err));
  setInterval(() => runScanIfDue().catch(err => console.error('Scan error:', err)), 15 * 60 * 1000);
  console.log('Scheduler running. Ren will scan every 15 minutes: outcomes → expire stale → pending outcomes → entry alerts → cleanup → new setups.');
}

const isScanning = () => scanInProgress;
const lastScan = () => lastScanAt;

module.exports = { runScan, runScanIfDue, startScheduler, isScanning, lastScan };
