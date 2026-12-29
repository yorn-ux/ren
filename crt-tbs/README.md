# CRT + TBS, version 1 (research only)

Candle Range Theory with a Turtle Soup entry, on Gold. It is separate from the SMC playbook (which was rejected), is
not connected to Ren's chat, scans or approvals, places no orders, and uses no language model. **It has not been shown
to work.**

## Rules as implemented (frozen)
1. **Range:** the previous completed trading day's high (PDH) and low (PDL).
2. **Short:** a 15m candle trades above PDH, and that candle or the next 15 minutes closes below PDH.
   **Long** is the mirror at PDL.
3. **Entry:** at the confirmation close. **Stop:** 0.01 beyond the highest (lowest) wick of the sweep.
   **Target:** the other side of the range.
4. At most one trade a day. No re-entry after a stop.
5. If both PDH and PDL are traded beyond before a confirmation, no trade that day (logged as ambiguous).
6. Skip when the stop is not beyond the entry after spread, or reward-to-risk is below 1.5.
7. Skip the day when the previous day's range is below 1.0 times the average daily range.
8. A position still open at the end of the day is closed at that day's last 15m close.

No order blocks, zones, BOS/CHoCH, FVGs, EMA or trend filters, session filters, partials, break-even or trailing.
**News is not filtered in v1.**

## Trading day and time zone
UTC calendar days, Monday to Friday. The data is UTC, and Ren's existing daily levels also use UTC days and ignore
weekends. Sunday-evening candles are dropped, so Monday's previous day is Friday. Holidays with little data count as
days.

**Average daily range:** the mean of high minus low over the 14 completed trading days that end with the previous
day. The first 14 days of the data are warm-up.

## Choices the specification left open
These were fixed before any run on real data.
- A sweep starts only when price goes beyond the level **from inside** (the previous close was not beyond it).
  Otherwise any candle closing back inside after a long breakout would count. A new sweep can start after a close
  back inside.
- A confirmation skipped for reward-to-risk or an invalid stop does not use up the day's trade.
- The average range includes the previous day.
- A confirmation on the day's last candle is still taken and closed at that same close.

## Execution assumptions
- Candles are treated as bid prices. Longs fill at the ask; shorts are stopped and take profit at the ask.
- **Costs are assumed, not measured:** spread 0.30 and slippage 0.10 by default (`--spread`, `--slippage`).
  Slippage applies to entry, stop and end-of-day exits, not to the target.
- Which trades exist is decided at the 1x assumed cost. 0x and 1.5x rerun the same signals with different costs.
- **If one candle reaches both stop and target, the stop is assumed first.**
- A candle opening beyond the stop exits at its open. A gap beyond the target exits at the target.
- Exits are checked from the candle after the entry.
- R is measured from each fill to its stop, **so the R unit changes with the cost level**: long
  `close + spread + slippage - stop`, short `stop - close + slippage`.
- In the log, `cost_r` is what was taken out of that trade's price move, and `gross_r = net_r + cost_r`. It is not the
  whole effect of costs: the spread also changes which stops and targets are reached, and the R unit. `gross_r` is
  therefore not the 0x result. `node crt-tbs/audit.js` separates the three effects.

## Run
```
node crt-tbs/test.js
node crt-tbs/backtest.js data/XAUUSD_M5_2022_2023.csv data/XAUUSD_M5_2024.csv data/XAUUSD_M5_2025.csv data/XAUUSD_M5.csv --trades crt-tbs/results/trades.csv
```
5m or 15m files are accepted; 15m candles are built from 5m. Fetch missing files with
`node backtest/fetch.js XAU/USD FROM TO data/NAME.csv 5m`.

## How results are read
- **Gold 2022 to 2026 is EXPLORATORY.** Those years were seen during SMC research. They cannot prove an edge.
- **Pass marks for a later test on unseen data**, set before any result: at least 100 trades where feasible,
  expectancy above 0, profit factor at least 1.2, and expectancy above 0 at 1.5x costs.
- No parameter sweeps, added filters or rule changes after seeing results. A bug is fixed, rerun and reported.
