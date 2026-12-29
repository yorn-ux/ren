# Test protocol, written 29 December 2026, before any result of the corrected code or the weekly filter

## Status
- Playbook v5 has **no demonstrated edge**. Demo only.
- Nasdaq is suspended (`suspended` in `smcConfig.js`) until its backtest is verified against a second data source
  and it has a research hypothesis of its own.
- Gold 2024, 2025 and 2026 have been looked at many times. They are **observed research data**, never validation.

## The one hypothesis
Trade Gold only in the direction of the weekly regime: buys when the last completed week closed above the
20-week EMA of weekly closes, sells when it closed below. Nothing else changes: not entry, stop, target,
displacement, score, sessions or limits.

Reason it might hold: trading with a slow trend avoids fading it.
Reason to doubt it: it was proposed after seeing that buys did better than sells during a long rise in gold, so on
2024-2026 it is likely to look good whether or not it works.

## Stage A: historical screen, Gold 2022 and 2023, run once
These years have not been used to test these rules. Daily candles from 2019 warm up the EMA.
The filtered run must meet **all** of these on the two years together:
1. at least 60 trades,
2. expectancy above 0 and above the unfiltered expectancy,
3. profit factor at least 1.2,
4. expectancy above 0 with execution costs at 1.5x.

If it fails any, the hypothesis is **rejected**. No second variant (another length, timeframe or average) is tried.
If the data cannot be fetched, stage A is skipped and recorded as not done; observed years do not replace it.

## Stage B: forward test, from 1 January 2027
Only if stage A passes. Rules and settings are frozen; the report prints a fingerprint of them.
Evaluate once, at 100 filtered trades. All must hold:
1. the lower end of the 95% block-bootstrap interval of expectancy is above 0,
2. profit factor at least 1.2,
3. expectancy above 0 with costs at 1.5x,
4. maximum drawdown no more than 20R.

A drawdown above 30R at any time ends the test as failed. A rule change restarts it from zero trades.
At the observed pace (about 10 Gold trades a month before filtering) this may take well over a year.

## Rejection
If a stage fails, the recommendation is to stop using the strategy for trading. A negative result is a result.

## Frozen baselines
- Original: commit `6aaff2b` (also reproducible with `--original-fills`).
- Corrected: commit `5981a22`. Rules unchanged; only order handling differs.

## Stage A result, 29 December 2026: REJECTED
| Criterion | Required | Unfiltered | Weekly filter | Met |
|---|---|---|---|---|
| Trades | at least 60 | 193 | 107 | yes |
| Expectancy | above 0 and above unfiltered | -0.082R | -0.020R | no (better, but below 0) |
| Profit factor | at least 1.2 | 0.90 | 0.97 | no |
| Expectancy at 1.5x costs | above 0 | -0.139R | -0.068R | no |

The hypothesis is rejected. No other length, timeframe or average will be tried, and no forward test starts.
Gold 2022 to 2023 is now observed data too. Across 2022 to 2026 the unfiltered rules made 561 Gold trades for
about -22R. **Recommendation: do not trade playbook v5.** Outputs are in `stage-a-results/`.
