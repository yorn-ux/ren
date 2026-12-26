# Ren backtester

Replays Ren's rule engine (`strategies.js`) over historical candles, one 15-minute bar at a time, and reports how each
setup category would have done. **It contains no market data and no results.** Any numbers you see come from the candles
you supply. Nothing here shows the rules are profitable; it only lets you test them.

## 1. Supply the data

You need 15-minute candles for each pair (XAU/USD and EUR/USD), ideally 1 to 2 years. The 1h and 4h candles are built from
them, so you do not supply those. Format: a CSV with a header and these columns (any order, upper or lower case):

```
time,open,high,low,close
2025-01-06T00:00:00Z,2058.31,2059.02,2057.88,2058.74
```

- `time` is the candle **open** time in **UTC**. ISO text, `2025.01.06 00:00`, or epoch seconds/milliseconds all work.
  Broker exports in server time (often UTC+2/+3) must be converted to UTC, otherwise the 4h candles will not match yours.
- Prices should be **bid** prices (what MT5 exports). The backtester adds the spread itself when buying.
- Comma, semicolon or tab separated. MT5 "Export bars" files work (columns `<DATE> <TIME> <OPEN> ...`: merge date and time
  into one `time` column first, or use the fetch helper).

Ways to get data without a PC:
1. **Twelve Data** (you already have a key; the helper reads it from Ren's `.env`): `node backtest/fetch.js XAU/USD 2025-01-01 2025-12-31 data/XAUUSD_M15.csv`.
   Free plans limit calls and history; the helper pages and waits. It has not been run against the live service by the
   builders (no network in the build environment), so try a short range first.
2. MT5 on your phone cannot export history; use MT5 on any PC (Tools, History Center, Export) or a broker/other provider that offers CSV.
3. **Running it without a PC:** the repo works in GitHub Codespaces (github.com, your repo, Code, Codespaces). Run `npm install`,
   put the CSV files in `data/`, and run the command below in its terminal. A phone browser can drive Codespaces.

For a pure harness check (not market data, results meaningless): `node backtest/synth.js data/fake.csv XAU 90 3`.

## 2. Run it

```
node backtest/run.js --m15 data/XAUUSD_M15.csv --symbol XAU/USD --m15 data/EURUSD_M15.csv --symbol EUR/USD
```

Options: `--config my.json` (override any value in `strategyConfig.js`, e.g. `{"momentum":{"stopMode":"ob"}}`),
`--from 2025-03-01 --to 2025-12-31` (evaluation window; earlier candles are still used as history), `--out dir`
(default `backtest/out/`), `--pending-bars 8`, `--max-hold 192`, `--warmup 1600`, `--no-guards`.
Output: `report.md` (read this), `report.json`, `trades.csv` (every trade, to check by hand).

To compare two settings, run twice with different `--config` and `--out`, on the **same data**. To avoid fooling yourself,
choose settings on one period and confirm on a later period you did not tune on.

## 3. What the replay does (and does not)

- At each closed 15m bar the engine sees only candles up to that bar. The unfinished 1h/4h candle is passed as the "forming"
  candle, which the engine ignores. `backtest/test.js` checks that engine output at every bar is identical with and without later data.
- A setup found at a bar's close becomes a limit order that can fill from the **next** bar only, and lapses after `--pending-bars` bars
  or if the stop level trades first. One order or position at a time; the same opportunity is never taken twice.
- BUY fills at the ask (bid + spread) plus slippage; SELL at the bid minus slippage. Stops use the worse side of the spread plus slippage; targets fill at the price.
- If stop and target are both touched in one candle, the **stop is assumed first** (there is no lower-timeframe data to know better). A target touched in the same candle as the fill is ignored.
- Single take profit (TP2, or TP3 for a 1:3 setup, exactly as the live app sets it). The live advice to take partials and move to breakeven is not simulated.
- Net R = (price result - commission) / planned risk. Costs come from `strategyConfig.js` `costs` and are **placeholders**: put your broker's real numbers there.
- One position per pair, as live. The live two-trades-at-once cap spans both pairs, so it is not simulated (each pair is replayed on its own); combined drawdown can be worse than either pair alone.
- The live guards (3 setups/day, -2R day, pause after 3 losses) are applied unless `--no-guards`.
- The clock filter is applied (no new setups during the 12:45 to 2:00 AM Nairobi rollover or from 20:00 Nairobi on Friday; `--no-clock` turns it off). Open trades are closed at the market before the Friday close (from 21:00 UTC), as the live weekend reminder advises; `--hold-weekend` keeps them open.
- **Not applied:** the news filter (it needs the calendar at that time). Results are therefore a little optimistic on that.

## 4. Reading the report

- **Trades / Win rate / Avg R**: Avg R is the expectancy per trade in units of the planned risk (after costs). A win rate alone means nothing: 40% wins at 2R is profitable, 60% at 0.5R is not.
- **Profit factor**: gross wins divided by gross losses. Below 1 loses money; above 1 only matters with enough trades.
- **Max drawdown (R)** and **longest losing streak**: what the worst stretch felt like. Compare them with what you could stomach.
- ⚠ **fewer than 30 trades**: noise. Even 30 is thin; 100 or more per group is a better basis. Do not pick a winner among many small groups (with enough groups, one always looks good by luck).
- **By grade / direction / regime**: trend regime = 4h efficiency over 12 candles (>=0.45 strong, >=0.25 weak, else ranging); volatility regime = 1h ATR against its last 500 values (top quarter high, bottom quarter low). Both use only data available at signal time.
- **Momentum: sweep present or not**: shows whether momentum trades that also had a sweep behave differently.
- **How far trades moved**: the report shows how many losing trades first ran 0.5R or 1R in your favour (direction fine, exits are the problem) and how many never moved in favour (entry or direction wrong). `trades.csv` has `mfeR` (best move for you) and `maeR` (worst move against you) for every trade.
- **Why candidates were rejected**: how often each gate removed a candidate, counted per 15m bar, so the same idea is counted many times. Use it to see which gate does the work, not as a trade count.
- Engine setups seen vs traded: the difference is orders not filled, duplicates, guards and trades in progress (`skipped` in the report).
- Costs, data quality (broker vs Twelve Data prices) and the single test period all change the answer. Treat a good result as "worth watching live with small risk", not as proof.

## 5. Diagnostic audit and controlled experiments

Run the diagnostics on the same exported 15-minute candle files:

```
node backtest/diagnose.js --m15 data/XAUUSD_M15.csv --symbol XAU/USD --m15 data/EURUSD_M15.csv --symbol EUR/USD
```

Or use `npm run backtest:diagnose -- --m15 ... --symbol ...`.

This writes `backtest/diagnostics/diagnostics.md` and `diagnostics.json`:
- The current `main` defaults to `h4Gate: either` and `h4NetAtr: 0.75`; the earlier 2.0-ATR net-only rule is included explicitly as the `net-only 2 ATR` comparison. The current baseline is therefore not identical to the earlier report unless the same full configuration is supplied with `--config`.
- H4 momentum ablation: current settings, net-only thresholds (0.5, 0.75, 1, 1.25, 1.5 and 2 ATR), efficiency-only, both gates, and gate-off diagnostic ceiling. All other rules and the candle data remain fixed.
- Matched-entry exit experiments: original exits, breakeven after 1R, partial at 1R with the remainder at breakeven, and trailing behind confirmed M15 swings. These reuse the exact baseline fills; if an alternative exit would overlap a later baseline entry, that later entry is skipped and counted.
- Unique momentum impulse candidates and sweep setup candidates: repeated M15 evaluations are deduplicated by pair, category, direction and the H1 impulse/sweep candle identity. The last observed gate result is reported. Global rejections before an impulse or sweep story exists remain per-bar counts.
- Exact intraday data-gap timestamps and durations.

The regular `node backtest/run.js ...` report now also includes a trade-by-trade audit, MFE/MAE in R, risk distance, applied cost assumptions and exact data gaps. Excursions use 15m OHLC; the order of intrabar extremes is unknowable. The exit bar therefore records only the conservative known exit-side excursion.

**Important:** H4 ablation is sensitivity analysis, not a search for the best-looking threshold. Exit experiments use a matched baseline entry cohort and can skip later trades to preserve one active position. Neither report proves profitability. Supply enough historical data and verify costs against the actual broker/account before interpreting the results.

## Running it on the same phone that runs Ren (Termux)
`cd ren && git pull`, then `node backtest/fetch.js XAU/USD 2026-11-01 2026-11-30 data/XAUUSD_M15.csv`, then `node backtest/run.js --m15 data/XAUUSD_M15.csv --symbol XAU/USD`. No second machine needed. Stop the Ren server first if the phone is slow. `data/` and `backtest/out/` are not committed, so the key and your data stay local.

## Investigation tools (entry logic)

- `--funnel` (run.js): counts **unique candidates** (one H1 sweep or one H1 momentum impulse candle) by the furthest stage each reached, per pair and category, the global momentum gates as unique H1 hours blocked, and what happened to each qualified signal (ordered, filled, blocked by clock/guard/busy). Trades are identical with or without it; it is slower because blocked bars are analysed too.
- `trades.csv` now has audit columns: signal price, bars from signal to fill, confirmation type, stop size in 1h ATR, distance of price from the entry (15m ATR), age of the tap/BOS/story, 4h location and efficiency, missing items, target room.
- Exit experiments in run.js: `--tp-r N`, `--breakeven-at R`, `--partial-at R [--partial-frac F]`, `--trail-after R`. Entries stay identical; changes act from the next bar; a bar that reaches the trigger and the stop counts as a stop.
- `ablate.js`: one setting changed per experiment on identical data (`--list`, `--exp a,b`, `--common-range`). It never picks a "best" setting; treat anything under 30 trades as noise.

## Validation tools

- `validate.js`: configurations A (original), B (`maxMissing` 1), C (15m BOS required), D (BOS and rejection required), cost stress (x2, zero) and stop-placement experiments, sliced by pair, year, half-year, direction, category and an optional development/validation/final split (`--dev-end`, `--val-end`). Each configuration is replayed once over the full file and trades are sliced by signal time; results are cached per configuration so an interrupted run resumes.
- `dataaudit.js`: independent data audit (ordering, duplicates, OHLC validity, filler candles, every gap classified).

## Day-trading playbook (research)

`--playbook intraday` replays `intraday.js`: the default setup is Yorn's model: 4h supply/demand zone, then a 1h break of structure away from it, then a 15m break (confirmation), then a limit entry at the order block or fair value gap that move created, stop beyond the origin of the move. `setups: ["zone"]` is the simpler zone-touch entry. Older experiments (session sweep, trend pullback) are available via `config.intraday.setups`; London/New York hours only; stop beyond the sweep/pullback extreme; fixed 2R; everything flat by 20:00 UTC (`--flat-hour N`). Add `--study` for the random-time and wrong-way controls. It is not wired into the live brain. No edge is claimed until it beats the random-time control in both 2023-24 and 2025-26.
