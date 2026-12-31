# Donchian Breakout 1H, version 1

A separate research test on Gold (XAU/USD). Backtest only: it is not connected to Ren's suggestions, scheduler, approvals or any live execution. Groq and Gemini play no part in it.

## Run

```
node donchian/test.js
node donchian/backtest.js data/XAUUSD_M5_2022_2023.csv data/XAUUSD_M5_2024.csv data/XAUUSD_M5_2025.csv data/XAUUSD_M5.csv
```

`node donchian/audit.js` with the same files measures concentration, uncertainty, long bias, costs, data gaps and fills, without changing anything.

The runner writes `donchian/results/report.txt` and `donchian/results/trades.csv` (1x costs). It refuses files that start before 2022.

## Rules as implemented (frozen)

- **Candles:** 1 hour, built from the 5-minute files by UTC clock hour.
- **Entry channel:** highest high and lowest low of the previous 20 candles in the file, excluding the current one.
- **Entry:** a close above the upper level (long) or below the lower level (short). A close equal to the level is not a breakout. Enter at the next candle's open.
- **Stop:** 2.0 x ATR from the entry fill price, fixed. No target, trailing stop, breakeven or partials.
- **Exit:** a close below the lowest low (long) or above the highest high (short) of the previous 10 candles. Exit at the next candle's open.
- **One position at a time.** Signals are ignored while it is open. No signal is taken from the candle on which a trade was closed, in either direction. Any later close beyond the 20-candle channel is a fresh signal, including one that continues the same move.
- **No end-of-day exit.** Positions hold overnight and over weekends.
- **News is not filtered**, and there is no session, trend or indicator filter.

## Time and missing candles

Timestamps are UTC and mark the candle's **open**. `signal_time` is the close of the signal candle; `entry_time` is the next candle's open. An exit at an open is stamped with that open; a stop inside a candle is stamped with that candle's close, because the exact minute is unknown.

The shared loader drops the weekend closure. An entry is skipped and logged (`entry_candle_missing`) if the next candle opens later than the next hour the market should be open. Scheduled closures (weekends and the 17:00 New York hour) do not count as missing; holidays and data holes do. A channel exit cannot be skipped: it fills at the next candle there is. Channels and ATR count candles, so they span closures. No order rests or expires.

## ATR

Wilder's ATR, 14 periods. True range is the largest of high - low, |high - previous close| and |low - previous close|. The first value is the average of the first 14 true ranges, then ATR = (previous x 13 + true range) / 14. The value used is the one at the signal candle's close.

## Price type and costs

**Unverified assumption:** TwelveData's XAU/USD candles are treated as **bid** prices. Its help pages describe the forex feed, which includes gold, as a composite **mid** price, but do not say this for historical candles. Because stops and exits are measured from the fill, a constant offset between bid, mid and ask does not change any result. Spread 0.30 and slippage 0.10 are **assumed, not measured**.

| | Long | Short |
|---|---|---|
| Entry | open + spread + slippage | open - slippage |
| Stop triggered when | low <= stop | high + spread >= stop |
| Stop fill | stop - slippage | stop + slippage |
| Gap through the stop | open - slippage | open + spread + slippage |
| Channel exit | open - slippage | open + spread + slippage |

R is the stop distance, 2 x ATR, so it is the same at every cost level. `cost_r` is what costs took from that trade's price move; `gross_r = net_r + cost_r`.

Each cost level (0x, 1x, 1.5x) is a full independent run. The stop is placed from the fill, so a higher cost can move an exit and therefore later trades.

A trade still open when the data ends is marked at the last close, listed, and left out of the statistics.

## Research rules

No parameter sweeps, optimisation or added filters, and no rule changes after seeing results. Bugs are fixed and reported before and after. 2022-2026 has been seen in earlier research, so results on it are **exploratory**. Unseen years are not to be run until Yorn asks.

Marks fixed in advance for a future unseen test: at least 100 trades where feasible, expectancy above 0, profit factor at least 1.2, expectancy above 0 at 1.5x costs, and frequency reported honestly even if below 3 a week.

## Clean-data retest

`node donchian/clean_data.js OLD_FILES...` downloads XAU/USD 5m into `data/xauusd_5m_v2_clean/` (needs `TWELVEDATA_API_KEY` in `.env`; resumable), compares it with the old files over the same period, and reruns the frozen rules only if holes (or candles inside holes) are at least halved. Output: `donchian/results_v2/`. It does not write to old data or to `donchian/results/`. Still the same seen period: exploratory.

## Second data source (Dukascopy)

`npm install --prefix data/tools --no-audit --no-fund dukascopy-node@1.52.0` then `node donchian/dukascopy_data.js OLD_FILES...`. Downloads XAU/USD 5m bid candles into `data/xauusd_5m_v3_dukascopy/` (resumable; does not get around bot checks), checks the four ordinary-day gaps first, and reruns the frozen rules only if candles inside ordinary-day holes are at least halved. Output: `donchian/results_duk/`. Exploratory: same seen period.
