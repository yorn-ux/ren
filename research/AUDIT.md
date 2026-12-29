# Execution audit, 29 December 2026

## Found and fixed
| Fault | Where | Effect on earlier results | Fix |
|---|---|---|---|
| A waiting order was not cancelled when price reached the target first, and could fill later | backtest | Unknown in direction | Cancelled. One candle reaching both, not opening at the entry, is also cancelled |
| A candle opening beyond the stop still exited at the stop price | backtest | Flattered losses | Exits at the open |
| The 2-hour order life was counted in candles, so it stretched across missing data | backtest | Mostly Nasdaq (Deriv has no overnight candles) | Counted in time |
| Weekend close needed a candle after 21:00 UTC on Friday, which some feeds lack | backtest | Nasdaq positions could be held over the weekend | Last candle before the gap also closes |
| Live orders never expired, and tracked trades used 15m candles | live | Live results would not match the backtest | 2-hour expiry, 5m candles, approval refused after 2 hours |
| The live engine read weekend filler candles that the backtest drops | live | Live and backtest saw different charts | Removed from 5m, 15m and 1h |
| The limit of 8 suggestions a day was not in the backtest | backtest | Small | Added |

## A wrong statement that was made
The report line "spread and slippage cost about N R" added spread to slippage as if both came out of the result.
They do not. In this model the spread changes which orders fill and which stops and targets are reached; only
slippage and commission are subtracted. "Profit before costs" figures taken from that line are not valid.
The line is removed. Use `--sensitivity`, which reruns the trades with costs at 0x, 1x, 1.5x and 2x.

## Checked, no change
Closed candles only for signals; orders fill from the next candle; no target credit on the fill candle; stop first
when a candle reaches both; bid/ask sides for buys and sells; the same setup is not taken twice.

## Still approximate
- Spread and slippage are fixed assumptions (Gold 0.30 and 0.10). Entry slippage on a limit order is pessimistic.
- Twelve Data prices are treated as bid. They may be mid prices.
- The backtest builds 4h and daily candles from 5m in UTC; the live feed's daily boundaries may differ.
- No news filter, approval delay or partial fills.
- On the fill candle, a gap through both entry and stop is counted as a full loss.

## Reproducing the original figures
`node backtest/smc.js FILE SYMBOL --original-fills --trades research/logs/NAME.csv` uses the earlier order
handling. On synthetic data it matched the original code (6aaff2b) trade for trade. The original runs did not
write trade logs; their printed results are in `original-results/`.
