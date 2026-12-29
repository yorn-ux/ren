#!/usr/bin/env node
// US100 (Nasdaq) comes from Deriv, which needs no key:  node backtest/fetch.js US100 2025-01-01 2025-12-31 data/US100_2025.csv
// Downloads 15m candles from Twelve Data into a CSV the backtester can read. NOT tested against the live service
// from the build environment (no network there): run it once with a small range and check the file.
//   (the key is read from Ren's .env, or from the environment)
//   node backtest/fetch.js XAU/USD 2025-01-01 2025-06-30 data/XAUUSD_M15.csv
// The free plan limits requests per minute and rows per request; the script pages backwards in blocks of 5000 and waits between calls.
const fs = require('fs');
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });   // the same .env Ren uses
const [symbol, from, to, file, interval = '15m'] = process.argv.slice(2);   // interval: 15m (old engine) or 5m (playbook v5)
const key = process.env.TWELVEDATA_API_KEY;
const { isDerivSupported, getDerivCandles } = require('../derivSource');
if (!symbol || !from || !to || !file || (!key && !isDerivSupported(symbol))) { console.error('usage: TWELVEDATA_API_KEY=... node backtest/fetch.js SYMBOL FROM(YYYY-MM-DD) TO(YYYY-MM-DD) out.csv [5m|15m]'); process.exit(2); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fromDeriv() {
  const start = Date.parse(`${from}T00:00:00Z`) / 1000, rows = new Map();
  let end = Date.parse(`${to}T23:59:59Z`) / 1000;
  for (let page = 0; page < 200 && end > start; page++) {
    // A year is many requests and Deriv drops one now and then: wait and ask again.
    let candles;
    for (let attempt = 1; !candles; attempt++) {
      try { candles = await getDerivCandles(symbol, interval, 5000, end); }
      catch (e) {
        if (attempt >= 6) throw e;
        console.log(`connection dropped, trying again in ${attempt * 5}s`);
        await sleep(attempt * 5000);
      }
    }
    const older = candles.filter(c => c.time <= end);
    if (!older.length) break;
    for (const c of older) if (c.time >= start) rows.set(c.time, c);
    console.log(`${older.length} candles back to ${new Date(older[0].time * 1000).toISOString().slice(0, 16)}`);
    end = older[0].time - 1;
    await sleep(1000);
  }
  const sorted = [...rows.values()].sort((a, b) => a.time - b.time);
  if (!sorted.length) throw new Error('Deriv returned no candles for those dates');
  fs.mkdirSync(require('path').dirname(file), { recursive: true });
  fs.writeFileSync(file, 'time,open,high,low,close\n' + sorted.map(c => `${new Date(c.time * 1000).toISOString()},${c.open},${c.high},${c.low},${c.close}`).join('\n'));
  console.log(`wrote ${sorted.length} candles to ${file}, from ${new Date(sorted[0].time * 1000).toISOString().slice(0, 10)}. Deriv quotes are not identical to your broker's.`);
}

(async () => {
  if (isDerivSupported(symbol)) return fromDeriv();
  const rows = new Map(); let end = `${to} 23:59:59`;
  for (let page = 0; page < 200; page++) {
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${interval === '1d' ? '1day' : interval.replace('m', 'min')}&outputsize=5000&timezone=UTC&order=DESC&start_date=${encodeURIComponent(from + ' 00:00:00')}&end_date=${encodeURIComponent(end)}&apikey=${key}`;
    const res = await fetch(url); const j = await res.json();
    if (j.status === 'error') { if (/limit|credits|minute/i.test(j.message || '')) { console.log('rate limit, waiting 65s'); await sleep(65000); page--; continue; } throw new Error(j.message); }
    const vals = j.values || []; if (!vals.length) break;
    for (const v of vals) rows.set(v.datetime, v);
    const oldest = vals.at(-1).datetime; console.log(`${vals.length} candles back to ${oldest}`);
    if (vals.length < 5000 || oldest <= from + ' 00:00:00') break;
    end = new Date(Date.parse(oldest.replace(' ', 'T') + 'Z') - 1000).toISOString().slice(0, 19).replace('T', ' ');
    await sleep(8000);
  }
  const sorted = [...rows.values()].sort((a, b) => (a.datetime < b.datetime ? -1 : 1));
  fs.mkdirSync(require('path').dirname(file), { recursive: true });
  fs.writeFileSync(file, 'time,open,high,low,close\n' + sorted.map(v => `${v.datetime.length === 10 ? `${v.datetime}T00:00:00` : v.datetime.replace(' ', 'T')}Z,${v.open},${v.high},${v.low},${v.close}`).join('\n'));
  console.log(`wrote ${sorted.length} candles to ${file}. Twelve Data quotes are not identical to your broker's: results are indicative only.`);
})().catch(e => { console.error('fetch failed:', e.message); process.exit(1); });
