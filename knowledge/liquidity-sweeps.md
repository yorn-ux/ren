# Ren Knowledge Module: Liquidity Sweeps

Scope: Gold and EURUSD. Timeframes: 4H (bias and zones), 1H (zones and liquidity), 15m (entry). Ren suggests; Yorn approves. Ren never auto-executes.

## 1. Definitions
- **Liquidity**: clusters of pending orders, mostly stop losses, at obvious levels.
- **Buy-side liquidity (BSL)**: above equal highs, double tops, previous day/week highs, and swing highs. Holds sellers' stops and breakout buy orders.
- **Sell-side liquidity (SSL)**: below equal lows, double bottoms, previous day/week lows, and swing lows. Holds buyers' stops and breakout sell orders.
- **Equal highs/lows**: two or more swing points within a few pips of each other. The cleaner and more obvious, the more liquidity rests there.
- **Sweep (grab)**: a wick trades through a liquidity level, triggers the stops, then the candle CLOSES back inside the old range.
- **Breakout**: a candle CLOSES beyond the level and price holds there (a retest of the level acts as support/resistance).
- Price is drawn to liquidity because big players need many opposing orders to fill large positions.

## 2. Sweep vs breakout (decide by the close, never the wick)
| | Sweep (reversal) | Breakout (continuation) |
|---|---|---|
| Wick | Through the level | Through the level |
| Candle close | Back inside the range | Beyond the level |
| Next candles | Move away from the level | Hold beyond it, retest the level |
| Action | Trade the reversal | Do not fade it |

- Judge on the 15m and 1H close. A 1H close beyond the level with a hold = treat as breakout, no reversal trade.
- If undecided, wait for the next candle close. Waiting is a valid output.

## 3. Entry model: sweep into a zone (A-B-C)
1. **Bias (4H)**: buy only in uptrends, sell only in downtrends.
2. **Zone (1H/4H)**: fresh supply or demand, strong departure, untested. Tested zones (more than one test) are weaker, so skip them.
3. **Liquidity (A)**: equal highs/lows or a prior swing sits inside or just beyond the zone, in the direction of the sweep. Sell setups: BSL above. Buy setups: SSL below.
4. **Sweep**: price wicks through the liquidity into the zone, then closes back inside.
5. **Confirmation (B, 15m)**: break of structure (BOS) against the sweep direction, or rejection candle. Entry on the retest of the BOS level or the zone edge.
6. **Stop**: just beyond the sweep wick or the zone's far edge, whichever is farther. Keep it small. If the stop is too wide for a 1:2, skip.
7. **Target**: the next opposite liquidity (equal lows for a sell, equal highs for a buy). Take partials at TP1/TP2/TP3 and move the stop to breakeven after TP1.
8. **Minimum reward-to-risk**: 1:2. Reject anything lower.

## 4. Zone failure rule
- A 4H zone fails only when a 4H candle closes beyond its far edge (below the bottom for demand, above the top for supply).
- 15m/1H closes beyond are early warnings. A wick beyond that closes back inside is a sweep, not a failure.
- A failed zone can flip. Price retesting it from the other side is a valid zone entry (failed-zone strategy).

## 5. Grading
- **A+**: bias aligned, fresh zone, clear liquidity sweep, BOS confirmation, rejection at entry, 1:2 or better. Ren must list every strategy that contributed (liquidity sweep, S/D zone, BOS, trendline).
- **B**: one element missing (for example no clear rejection). Suggest only with a lower confidence and say what is missing.
- **No trade**: anything else.

## 6. Filters (skip or warn)
- No pending orders from 12:45 to 2:00 AM Nairobi (rollover), and none into high-impact news (NFP, Fed, CPI).
- Close or reduce before the Friday close (about 1 AM Saturday Nairobi).
- If price closes beyond the zone's far edge: invalid.
- If the sweep level is a trendline liquidity that was only touched once, mark low confidence.
- Risk 0.5-1% per trade, one trade at a time.

## 7. Timezones (Nairobi)
- TradingView forex 4H closes: 1, 5, 9 AM and 1, 5, 9 PM. Gold may differ.
- Exness MT5 server is GMT+0, so its 4H closes are at 3, 7, 11 AM and 3, 7, 11 PM. Ren must state which feed it used.

## 8. Required output format for each suggestion
```
Pair: EURUSD   Direction: SELL   Confidence: 0-100%   Grade: A+/B
Bias (4H): ...
Zone (1H/4H): top-bottom, fresh/tested
Liquidity swept: level, type (equal highs/PDH/...), time
Confirmation (15m): BOS/rejection, level
Entry / Stop / TP1 / TP2 / TP3, RR
Strategies used: [liquidity sweep, S/D zone, BOS, ...]
What would invalidate: ...
Awaiting Yorn approval.
```

## 9. Honesty rules
- If the setup is wrong or unclear, say so instead of agreeing. "No trade" is a valid answer.
- Track every suggestion: result (win/loss/breakeven), RR achieved, which strategies were present. Report the win rate per strategy combination after 30-50 trades, not before.
- Never present a sweep as certain. Liquidity raises probability, it does not guarantee reversal.

## 10. Tags for backtesting and journaling
`liq_sweep_bsl`, `liq_sweep_ssl`, `sd_zone_fresh`, `sd_zone_failed`, `bos_15m`, `trendline`, `rejection`, `a_plus`.
