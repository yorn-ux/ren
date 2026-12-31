// Playbook v5 checks, one block for each item in the update instructions.   node test/smc.test.js
process.env.REN_ENGINE = 'smc'; // these tests cover the SMC engine, which is on hold in the live app
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ren-smc-')), 't.db');
delete process.env.DATABASE_URL;
process.env.CALENDAR_URL = 'http://calendar.test/x';
process.env.REN_SMC_CONFIG = '{"suspended":[]}';      // the limit checks use both markets

const { analyze, entryZone, zoneUse, dealingRange } = require('../smc');

let pass = 0, fail = 0;
const ok = (c, name, extra) => { if (c) pass++; else { fail++; console.log('FAIL', name, extra ?? ''); } };
const sec = s => Date.parse(s) / 1000;

// ---- a synthetic Wednesday: an uptrend, a quiet Asian session, a London sweep of the Asian low ----
const NOW = sec('2026-03-11T09:00:00Z');
const bar = (t, o, c, high, low) => ({ t, open: o, close: c, high: high ?? Math.max(o, c) + 0.1, low: low ?? Math.min(o, c) - 0.1 });
function path5(points) {
  const out = [];
  let price = points[0][1];
  for (let k = 1; k < points.length; k++) {
    const [t0, p0] = points[k - 1], [t1, p1] = points[k];
    for (let t = t0; t < t1; t += 300) { const next = p0 + (p1 - p0) * (t + 300 - t0) / (t1 - t0); out.push(bar(t, price, next)); price = next; }
  }
  return out;
}
const group = (c, size) => c.reduce((out, x) => {
  const t = Math.floor(x.t / size) * size, l = out.at(-1);
  if (l && l.t === t) { l.high = Math.max(l.high, x.high); l.low = Math.min(l.low, x.low); l.close = x.close; } else out.push({ ...x, t });
  return out;
}, []);
// Rising zigzag of n candles ending before `end`: higher highs and higher lows.
function zigzag(end, size, n, start, step, swing) {
  return Array.from({ length: n }, (_, i) => {
    const wave = [0, 0.5, 1, 0.5, 0, -0.5, -1, -0.5];
    const at = i => start + step * i + swing * wave[((i % 8) + 8) % 8];
    const o = at(i - 1), c = at(i), p = ((i % 8) + 8) % 8;          // distinct wicks so the turns are real swings
    return bar(end - (n - i) * size, o, c, Math.max(o, c) + (p === 2 ? 0.6 : 0.1), Math.min(o, c) - (p === 6 ? 0.6 : 0.1));
  });
}

function scenario(changes = {}) {
  const day = d => sec(`2026-03-${d}T00:00:00Z`);
  const h = (d, hhmm) => sec(`2026-03-${d}T${hhmm}:00Z`);
  const m5 = path5([[day('07'), 1975], [h('08', '00:00'), 1995], [h('08', '12:00'), 1988], [h('09', '06:00'), 2015], [h('09', '15:00'), 2008], [h('10', '14:00'), 2040],
    [h('10', '18:00'), 2025], [h('11', '00:00'), 2012], [h('11', '03:00'), 2000], [h('11', '05:00'), 2022], [h('11', '07:00'), 2005], [h('11', '07:30'), 2001.5], [h('11', '07:45'), 2004], [h('11', '08:00'), 2002], [h('11', '08:20'), 1999.9]]);
  const at = t => m5.findIndex(c => c.t === t);
  m5.length = at(h('11', '08:15')) + 1;
  m5[at(h('11', '07:40'))].high = 2004.3;                       // the last internal high before the sweep
  const put = (hhmm, o, c, hi, lo) => m5.push(bar(h('11', hhmm), o, c, hi, lo));
  const prev = m5.at(-1).close;
  put('08:20', prev, 1998, prev + 0.1, 1996);                    // the sweep of the Asian low (2000)
  put('08:25', 1998, 1999.2, changes.weak ? 2000 : 1999.5, changes.weak ? 1996.8 : 1997.6);
  if (changes.falseSweep) { for (let k = 0; k < 6; k++) put(`08:${30 + k * 5}`.slice(0, 5), 1998 - k * 0.3, 1997.7 - k * 0.3); }
  else if (changes.weak) {                                          // the same break in small steps
    let p = 1999.2;
    for (const [hhmm, c] of [['08:30', 2000.2], ['08:35', 2001.2], ['08:40', 2002.2], ['08:45', 2003.2], ['08:50', 2004.3], ['08:55', 2004.8]]) { put(hhmm, p, c, c + 0.6, p - 0.6); p = c; }
  } else if (!changes.noShift) {
    put('08:30', 1999.2, 1998.8, 1999.4, 1998.2);                // last down candle: the order block
    put('08:35', 1998.8, 2006, 2006.2, 1998.7);                  // displacement through 2004
    put('08:40', 2006, 2007.5, 2008, 2002.5);                    // leaves a gap above 1999.4
    put('08:45', 2007.5, 2007, 2008, changes.mitigated ? 2000 : 2006);   // a dip back into the zone uses it up
    put('08:50', 2007, 2006.5, 2007.2, 2005.8);
    put('08:55', 2006.5, 2006.8, 2007, 2006);
  } else { for (const [hhmm, c] of [['08:30', 1999], ['08:35', 2000], ['08:40', 2000.5], ['08:45', 2000.2], ['08:50', 2000.8], ['08:55', 2001]]) put(hhmm, m5.at(-1).close, c); }
  put('09:00', m5.at(-1).close, m5.at(-1).close);               // forming
  const d1 = zigzag(day('11'), 86400, 60, 1900, 1.6, 12);
  d1.at(-1).high = 2040.5; d1.at(-1).low = 1988;
  const h4 = zigzag(day('10'), 14400, 80, 1906, 1.4, 14);
  return { d1, h4, h1: group(m5, 3600), m15: group(m5, 900), m5 };
}
const mirror = d => Object.fromEntries(Object.entries(d).map(([k, list]) => [k, list.map(c => ({ t: c.t, open: 4000 - c.open, close: 4000 - c.close, high: 4000 - c.low, low: 4000 - c.high }))]));
const run = (data, opts = {}, now = NOW) => analyze(data, 'Gold', new Date(now * 1000), { symbol: 'XAU/USD', ...opts });

// 1 bullish and 2 bearish sweep setups
const buy = run(scenario());
ok(buy.hasSetup && buy.direction === 'BUY', '1 bullish sweep setup', buy.reason || buy.message);
if (buy.hasSetup) {
  ok(buy.liquidity.kind === 'Asian low', '1 it was the Asian low', buy.liquidity.kind);
  ok(buy.stopLoss < 1996 && buy.entry > buy.stopLoss, '1 stop beyond the swept wick', [buy.entry, buy.stopLoss]);
  ok(buy.takeProfit - buy.entry >= 2 * (buy.entry - buy.stopLoss), '1 at least 1:2', buy.rr);
  ok(buy.score >= 80 && Object.values(buy.scoreParts).reduce((a, b) => a + b, 0) === buy.score, '1 scored 80 or more', buy.score);
  ok(buy.status === 'WAITING', '1 price has not returned yet, so WAITING', buy.status);
}
const sell = run(mirror(scenario()));
ok(sell.hasSetup && sell.direction === 'SELL' && sell.liquidity.kind === 'Asian high', '2 bearish sweep setup', sell.reason || sell.message);
ok(!run(scenario(), { config: { minScore: 101 } }).hasSetup, 'a score under the threshold is rejected');

// 3 false sweep, 4 no displacement, 5 CHOCH
const fake = run(scenario({ falseSweep: true }));
ok(!fake.hasSetup && fake.reason === 'false_sweep', '3 a breakout is not a sweep', fake.reason);
const weak = run(scenario({ weak: true }));
ok(!weak.hasSetup && weak.reason === 'weak_displacement', '4 break without displacement rejected', weak.reason);
const early = run(scenario({ noShift: true }));
ok(!early.hasSetup && early.reason === 'no_choch' && early.decision === 'WAIT', '5 no CHOCH yet means WAIT', [early.reason, early.decision]);

// 6 FVG and 7 order block freshness
const c = (o, cl, hi, lo) => ({ open: o, close: cl, high: hi, low: lo });
const gapUp = [c(10, 10, 10.5, 9.5), c(10, 13, 13.2, 9.9), c(13, 14, 14.5, 11)];
ok(entryZone(gapUp, { start: 0, push: 1 }, true)?.fvg === true, '6 valid bullish FVG found');
const noGap = [c(10, 10, 10.5, 9.5), c(10, 13, 13.2, 9.9), c(13, 14, 14.5, 10.2)];
ok(!entryZone(noGap, { start: 0, push: 1 }, true)?.fvg, '6 overlapping candles are no FVG');
const zone = { low: 9, high: 10 };
ok(zoneUse([c(11, 12, 12, 11), c(12, 12, 13, 11.5)], zone, 0, true) === 'fresh', '7 fresh zone');
ok(zoneUse([c(11, 10, 11, 9.8), c(10, 12, 12, 10.5)], zone, 0, true) === 'mitigated', '7 mitigated zone');
const used = run(scenario({ mitigated: true }));
ok(!used.hasSetup && used.tried.BUY === 'zone_mitigated', '7 a used zone is not traded', used.tried);

// 8 premium and discount
const range = dealingRange([c(1, 2, 3, 1), c(2, 3, 4, 2), c(3, 9, 10, 3), c(9, 8, 9.5, 7), c(8, 7, 9, 6), c(7, 6, 7, 2), c(6, 7, 8, 3), c(7, 8, 9, 4)], 7, 2);
ok(range && range.high === 10 && range.low === 2 && range.mid === 6, '8 equilibrium is the middle of the range', range);
if (buy.hasSetup) ok(buy.location === 'discount' && buy.scoreParts['Premium/discount'] === 10, '8 buying in discount scores', buy.location);

// 10 spread and volatility, 16 missing and stale data
ok(run(scenario(), { spread: 5 }).reason === 'spread', '10 wide spread rejected');
const wild = scenario(); wild.m5.at(-2).high += 200;
ok(run(wild).reason === 'abnormal', '10 abnormal volatility rejected');
ok(run({ ...scenario(), m5: [] }).dataUnavailable === true, '16 missing data is reported');
ok(run(scenario(), {}, NOW + 3600).reason === 'data_stale', '16 stale data is reported');
ok(run(scenario(), {}, sec('2026-03-11T20:00:00Z')).hasSetup === false, 'no setups outside the trading window');
// No future candles: adding later candles changes nothing about the decision at the same moment.
const later = scenario(); later.m5.push(bar(NOW + 300, 2007, 1900), bar(NOW + 600, 1900, 1800));
later.m5.sort((a, b) => a.t - b.t);
const same = run({ ...later, m5: [...later.m5.filter(x => x.t <= NOW), ...later.m5.filter(x => x.t > NOW)] });
ok(same.hasSetup && same.entry === buy.entry && same.stopLoss === buy.stopLoss, 'no look-ahead');

// 17 position sizing
const { positionSize } = require('../positionSize');
const spec = { equity: 10000, riskPct: 0.25, entry: 2000, stop: 1995, tickSize: 0.01, tickValue: 1, minLot: 0.01 };
const size = positionSize(spec);
ok(size.ok && size.lots === 0.05 && size.actualRisk === 25, '17 lot size from broker numbers', size);
ok(!positionSize({ ...spec, tickValue: undefined }).ok, '17 missing broker number: no size invented');
ok(!positionSize({ ...spec, equity: 100 }).ok, '17 smallest lot too risky: skip');
ok(!positionSize({ ...spec, riskPct: 1 }).ok, '17 above the maximum risk refused');

(async () => {
  // 9 news window
  const at = Date.now();
  global.fetch = async () => ({ ok: true, json: async () => [
    { title: 'CPI', country: 'USD', impact: 'High', date: new Date(at + 3600000).toISOString() },
    { title: 'FOMC Statement', country: 'USD', impact: 'High', date: new Date(at + 6 * 3600000).toISOString() }] });
  const { newsWindow } = require('../calendar');
  const cfg = require('../smcConfig').CONFIG.news;
  const blocked = async min => !!(await newsWindow(cfg, at + min * 60000)).blocking;
  ok(!(await blocked(44)) && await blocked(46) && await blocked(74) && !(await blocked(76)), '9 15 minutes either side of news');
  ok(await blocked(331) && await blocked(389) && !(await blocked(329)), '9 30 minutes either side of FOMC');

  // 11-15 limits, on the server
  const db = require('../db'); await db.ready;
  const guards = require('../guards');
  const { approveTrade } = require('../approvals');
  const ctx = JSON.stringify({ strategy: 'playbook-v5', riskPct: 0.25 });
  const add = async (uid, symbol, status, riskPct) => db.insert("INSERT INTO trades (user_id, symbol, name, direction, entry, stop_loss, take_profit, status, context, opened_at, closed_at) VALUES (?, ?, ?, 'BUY', 100, 99, 102, ?, ?, ?, ?)",
    uid, symbol, symbol, status, riskPct ? JSON.stringify({ strategy: 'playbook-v5', riskPct }) : ctx,
    status === 'pending_approval' ? null : new Date().toISOString().slice(0, 19).replace('T', ' '), status.startsWith('hit') ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null);
  const approve = async (uid, symbol) => approveTrade(uid, await add(uid, symbol, 'pending_approval'));

  for (const [uid, symbol, label] of [[11, 'XAU/USD', '11 Gold'], [12, 'US100', '12 Nasdaq']]) {
    await add(uid, symbol, 'hit_tp'); await add(uid, symbol, 'hit_tp');
    const r = await approve(uid, symbol);
    ok(!r.success && /maximum for one market/.test(r.message), `${label}: third trade of the day refused`, r.message);
  }
  for (const s of ['XAU/USD', 'XAU/USD', 'US100', 'US100']) await add(13, s, 'hit_tp');
  const fifth = await approve(13, 'XAU/USD');
  ok(!fifth.success && /daily maximum/.test(fifth.message), '13 fifth trade of the day refused', fifth.message);
  await add(14, 'XAU/USD', 'hit_sl', 0.5); await add(14, 'XAU/USD', 'hit_tp', 0.01); await add(14, 'US100', 'hit_sl', 0.5);
  const lost = await approve(14, 'US100');
  ok(!lost.success && /Daily loss limit/.test(lost.message), '14 daily loss limit', lost.message);
  await add(15, 'XAU/USD', 'hit_sl'); await add(15, 'US100', 'hit_sl');
  const streak = await approve(15, 'XAU/USD');
  ok(!streak.success && /losses in a row/.test(streak.message), '15 stops after two losses in a row', streak.message);
  ok((await approve(16, 'XAU/USD')).success, 'a first trade of the day is approved');
  ok((await guards.state(17)).paused === false, 'a new account is not paused');

  // 9 and at approval: a suggestion cannot be approved inside the news window
  const calPath = require.resolve('../calendar'), realCalendar = require.cache[calPath];
  require.cache[calPath] = { id: calPath, filename: calPath, loaded: true, exports: { getCalendar: async () => ({ available: true }), newsWindow: async () => ({ blocking: { title: 'CPI' } }) } };
  delete require.cache[require.resolve('../approvals')];
  const blockedApproval = await require('../approvals').approveTrade(19, await add(19, 'XAU/USD', 'pending_approval'));
  ok(!blockedApproval.success && /CPI is too close/.test(blockedApproval.message), '9 approval refused during the news window', blockedApproval.message);

  require.cache[calPath] = realCalendar;

  // suspended market: nothing suggested or approved
  const { CONFIG } = require('../smcConfig');
  CONFIG.suspended.push('US100');
  const off = await approve(20, 'US100');
  ok(!off.success && /suspended/.test(off.message), 'a suspended market cannot be approved', off.message);
  CONFIG.suspended.pop();

  // 18 duplicate signals
  const stub = (file, value) => { const p = require.resolve(file); require.cache[p] = { id: p, filename: p, loaded: true, exports: value }; };
  stub('../marketHours', { isMarketOpenFor: () => true });
  stub('../calendar', { getCalendar: async () => ({ available: true, events: [] }), newsWindow: async () => ({ blocking: null, minutesToNext: null }) });
  stub('../smc', { evaluateStrategies: async () => ({ ...buy, price: 2006 }) });
  delete require.cache[require.resolve('../brain')];
  const { getTradeRecommendation } = require('../brain');
  const first = await getTradeRecommendation(18, 'XAU/USD', 'Gold');
  ok(first.hasSetup && /REN TRADE ANALYSIS/.test(first.text) && /Score: \d+\/100/.test(first.text), '18 first signal is saved', first.message);
  await db.run("UPDATE trades SET status = 'rejected' WHERE user_id = 18");
  const second = await getTradeRecommendation(18, 'XAU/USD', 'Gold');
  ok(!second.hasSetup && second.duplicateBlocked, '18 the same opportunity is not suggested again', second.message);

  // journal and daily report
  const { journal, addNote } = require('../journal');
  const j = await journal(14, 7);
  ok(j.metrics.profitFactor !== null && j.metrics.maxDrawdownR > 0 && j.metrics.byMarket.length === 2, 'journal measures', j.metrics);
  ok((await addNote(18, 1e9, 'x')).ok === false, 'cannot note a trade that is not yours');
  const { buildDailyReport } = require('../report');
  const text = await buildDailyReport(14);
  ok(/GOLD \(XAUUSD\)/.test(text) && /NASDAQ \(USTEC\)/.test(text) && /NEXT-DAY/.test(text), 'daily report sections');

  // the timer jobs load, run, and write one report a day at 23:00 Nairobi
  for (const m of ['../calendar', '../report']) delete require.cache[require.resolve(m)];       // drop the stand-ins
  const jobs = require('../jobs');
  await jobs.runJobs(new Date('2026-03-11T20:00:00Z'));
  ok((await db.get("SELECT value FROM state WHERE key = 'daily_report_day'"))?.value === '2026-03-11', 'daily report job runs');

  // the backtester runs on 5-minute candles
  delete require.cache[require.resolve('../smc')];
  const { simulate } = require('../backtest/smc');
  const trades = simulate([{ symbol: 'XAU/USD', candles: scenario().m5.slice(0, -1) }]);
  ok(Array.isArray(trades), 'backtester runs');

  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
