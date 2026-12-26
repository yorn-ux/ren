# Ren Playbook v3: Top-Down Liquidity Model for Gold and EUR/USD

Scope: XAU/USD and EUR/USD only. Charts: 4H, 1H, 15m. Ren suggests; Yorn approves. Ren never executes, never sees his balance, never handles passwords.
None of these rules is a guaranteed signal. Rules marked **[objective]** are coded and run on closed candles. Rules marked **[subjective]** need Yorn's judgement. Anything marked **[unproven]** has NOT been backtested: no win rate is known, and none may be quoted.

## 1. Sequence (always in this order)
4H context -> 1H liquidity event -> 1H displacement and structure confirmation -> 15m retracement -> entry -> stop -> target.
Skipping a step, or entering because price merely touched a zone, is not a trade.

## 2. Definitions
- **Swing high/low**: a candle whose high/low is beaten by the 2 candles each side (1H/4H) or 3 (15m). Only known after those candles close.
- **Market structure**: bullish = higher highs (HH) and higher lows (HL). Bearish = lower highs (LH) and lower lows (LL). Anything else = ranging. [objective]
- **BOS (break of structure)**: a candle CLOSES beyond the last swing in the direction of the trend. Continuation signal.
- **CHOCH (change of character)**: a candle CLOSES beyond the last opposing swing against the prevailing trend. First sign of a possible reversal; not yet a new trend.
- **BSL / SSL**: buy-side liquidity (stops above highs, equal highs) and sell-side liquidity (stops below lows, equal lows).
- **Sweep / stop hunt**: a wick trades through a level, then the candle closes back on the original side. A close beyond that holds = breakout, not a sweep.
- **Displacement**: a strong, one-directional candle. Coded: body at least 1.5x the median 1H body of the previous 20 candles AND range at least 1.2x the 1H ATR. [objective; thresholds unproven]
- **Order block (OB)**: the last candle that closed against the move, immediately before the displacement (bearish candle for a bullish move). It fails if a later 1H close goes through its far side. [objective]
- **Fair value gap (FVG)**: three candles where candle 1's high is below candle 3's low (bullish), or candle 1's low is above candle 3's high (bearish). Price often returns to it. [objective]
- **Supply / demand zone**: a tight base followed by a strong move away. Fresh = untested; tested once is acceptable; more is skipped. Fails on a close beyond the far edge on its own timeframe. [objective]
- **Dealing range, premium, discount, equilibrium**: the range from the last 4H swing low to the last 4H swing high. Above the midpoint = premium, below = discount, the midpoint = equilibrium. Buy in discount, sell in premium. [objective]
- **Internal vs external liquidity**: external = the range's swing highs/lows (the 4H extremes); internal = smaller 1H/15m swings inside it. External liquidity is the better target and the more meaningful sweep.

## 3. Step 1: 4H context (bias and location)
1. Read structure from the last two swing highs and lows: bullish, bearish or ranging. [objective]
2. Find the dealing range and classify price as premium or discount. [objective]
3. Mark unbroken 4H supply/demand zones. [objective]
4. Bias:
   - Bullish structure -> look for BUYS in discount (continuation). Sells only as a reversal at 4H supply.
   - Bearish structure -> look for SELLS in premium. Buys only as a reversal at 4H demand.
   - Ranging -> no continuation trades. A reversal is allowed only at a 4H zone.
5. Whether a particular pullback is "deep enough" or a swing is "major" is partly [subjective]. Ren uses the two most recent swings; Yorn should check the picture.

## 4. Step 2: 1H liquidity event (must agree with 4H)
A valid event needs all of:
1. **A meaningful level was swept**: equal highs/lows, OR within 0.75 1H ATR of a 4H swing, OR inside/near a 4H zone of the matching type. A random minor wick is not meaningful. [objective]
2. The sweep closed back (not a breakout) and no later 1H close went back beyond the level. Within the last 24 closed 1H candles. [objective]
3. **Displacement** in the new direction within 4 candles of the sweep. [objective]
4. **Structure shift**: a 1H close beyond the last opposing swing that existed before the sweep. With the 4H trend = BOS (continuation). Against it = CHOCH (reversal). [objective]
5. The displacement leaves an **OB**, and ideally an **FVG**. No OB = no trade. [objective]

## 5. Step 3: 15m entry (confirmation, never a blind entry)
1. Wait for price to retrace into the 1H OB. A touch is the START of the process, not the entry. [objective]
2. Confirmation after the touch: a 15m BOS in the trade direction, OR a rejection candle (wick at least half its range, closing in the trade direction's half). [objective]
3. Entry: at the broken 15m structure level (BOS) or at the OB edge (rejection only). Skip if price is more than 1 15m ATR from the entry, or already ran 1R past it.
4. If a 15m close goes through the far side of the OB, the block failed: no trade.

## 6. Core models
**BUY**: 4H bullish bias, or a credible reversal at 4H demand/important lows, with price in discount -> 1H sweep of sell-side liquidity below a meaningful low -> 1H bullish displacement and CHOCH/BOS; the last bearish candle before it = bullish OB; any bullish FVG -> 15m retrace into OB/FVG -> bullish confirmation -> stop beyond structural invalidation -> target at opposing liquidity.
**SELL**: the exact opposite (bearish bias or reversal at 4H supply, price in premium, sweep of buy-side liquidity, bearish displacement, last bullish candle = bearish OB, and so on).

```
BUY, continuation (price in discount, 4H bullish)
 4H:   HH ... HL ... [price pulls back into discount]
 1H:        .   .  sweep (wick below equal lows, closes back)
                    |  displacement up, closes above last lower high (BOS)
                    +-- OB (last red candle) + FVG
 15m:  retrace down into OB -> 15m BOS / rejection -> ENTER
 SL:   below the sweep wick / OB low.  TP: next high (1H/4H), at least 1:2
```

## 7. Setup categories
**A. Trend continuation (coded)**: with 4H structure, buy in discount / sell in premium, sweep + displacement + BOS. Grade A+ possible. A 4H zone at the sweep adds confluence.
**B. Liquidity-sweep reversal (coded, flagged [unproven])**: against the 4H trend or from a range, ONLY at a 4H supply/demand zone, after a sweep, displacement and CHOCH. Because it fights the higher timeframe it carries a built-in "missing" item, so it is capped at grade B and needs everything else to be perfect.
**C. Breakout and retest (NOT a separate setup)**: a close beyond a level that holds, then a retest. This is the same mechanics as continuation: BOS (the breakout) -> OB/FVG (the retest area) -> 15m trigger. Ren treats it as a continuation entry and does not trade breakouts as their own category. Whether a stand-alone breakout-retest rule adds anything beyond continuation is [unproven] and should only be tested separately after the other two have enough trades.
**D. Momentum continuation WITHOUT a sweep (coded, flagged [unproven], its own category `momentum`; audited rules, all thresholds in `strategyConfig.js`)**: markets can trend without taking an obvious high or low first, so the absence of a sweep never disqualifies a trade, and a sweep being present never blocks it either. Rules, all [objective]:
1. 4H: clear structure (HH+HL for buys, LH+LL for sells). Momentum gate (`h4Gate`, default `either`): net close move over the last 6 closed 4H candles of at least 0.75 four-hour ATR, OR trend efficiency (net move / path) over 12 candles of at least 0.25. No unbroken opposing 4H zone (tested zones included) within 1.0 four-hour ATR ahead. No premium/discount rule (`allowPremium`).
2. 1H: a displacement candle (same definition as section 2) within the last 20 closed candles that closes beyond the last EXTERNAL swing: a swing 5 candles wide and at least 1.0 ATR prominent against the preceding 20 candles. Minor two-candle swings do not count as a break of structure. Swings are confirmed only by candles after them, so nothing uses future data. The break must be this impulse. The last opposite candle before it is the OB; note any FVG.
3. Structural invalidation: the structural origin (lowest low, for buys, from the last confirmed 1H swing low before the impulse to the impulse) must hold; any later 1H close beyond it cancels the idea, and so does a close beyond the OB.
4. Controlled pullback: at least 2 candles, retracing between 10 and 90 percent of the impulse leg (the 90 percent ceiling exists because a retrace that reaches the OB is about 85 percent by construction; the preferred band 38 to 62 percent scores highest), with no opposing displacement candle.
5. Do not chase: skip if the impulse leg is longer than 12 ATR(14) measured on the candles BEFORE the impulse (`maxLegAtr`, null switches it off). Skip chop: the 20 closes before the impulse must have trend efficiency of at least 0.15.
6. 15m: same as section 5. A shallow pullback (under 30 percent) needs a 15m BOS; rejection alone is not enough.
7. Stop (`stopMode`, default `structure`): beyond the structural origin plus 0.1 1H ATR; if that is wider than 2 1H ATR (`maxRiskAtr1h`) the trade is skipped, never tightened. Modes `ob` (OB far side) and `pullback` (pullback extreme) exist for testing. Target: a real opposing liquidity price ahead (swing or unbroken zone); no real target means no trade. Net reward to risk after estimated costs must be at least 1.5 (`minNetRR`) and gross at least 1:2.
8. Grading, 100 points: 4H context 20, 1H structure 20, pullback quality 20, OB/FVG 10, 15m confirmation 15, reward and room 15. A+ at 80 or more, B at 60 or more, C at 50 or more (low confidence), below that no trade. Absence of a sweep is never a deduction. The score is a rule-of-thumb ranking, not a probability. Still tagged unproven; all numbers above are starting values, not tested values.
Not coded: "do not assume every FVG or OB will hold" is handled by requiring the 15m confirmation and the OB-failure checks; "weak consolidation vs healthy continuation" is approximated by the efficiency test, and Yorn should still look at the chart [subjective].

Overlap: A and C share the same entry; A and B differ by the 4H trend and by needing a 4H zone. When more than one category qualifies on the same opportunity, the first in the engine's order is the primary (the one suggested), the others are recorded as `otherSignals`, and only one trade is ever suggested for that opportunity id. Keep their results apart in the journal (Ren tags `continuation`, `reversal`, `momentum`; the Journal breaks results down by category, pair and grade). Target validation and net reward to risk apply to all categories. Run `node backtest/run.js` (see backtest/README.md) to test them on your own candle data.

## 8. Stop loss and take profit
- **Stop**: beyond the sweep extreme or the OB far side, whichever is farther, plus 0.1 1H ATR. Skip the trade if the stop is wider than 2x the 1H ATR (`maxRiskAtr1h`, was 1.5) ("stop too wide"). [objective]
- **Target**: the nearest unbroken opposing liquidity (1H or 4H swing, or opposing 1H zone). Minimum 1:2, else no trade. TP1/TP2/TP3 at 1R/2R/3R; the ratio is 1:3 only when 3R of room exists. [objective]
- Real risk includes spread, commission and slippage: if the spread is large relative to the stop, skip. [subjective; Ren cannot see the spread]

## 9. Position sizing (Yorn does this, Ren never assumes)
Ren does not know the balance or the broker's specs, so it does not output a lot size.
```
risk amount (account currency) = account balance x risk %
risk per 1.00 lot            = stop distance (price units) x contract size x (conversion to account currency)
lots                         = risk amount / risk per 1.00 lot   (round DOWN to the broker's lot step)
```
- EUR/USD: pip value depends on contract size and account currency. Read it from the broker's contract specification; do not assume "10 USD per pip".
- XAU/USD: contract size per lot differs between brokers (often 100 oz, not always). Read it from the specification and check the quote currency conversion.
- Include spread and commission in the risk. Check the number on the broker's own calculator before trading.
- Risk 0.25-1% per trade (Settings holds the figure). Never raise it to recover a loss.

## 10. Trade management
- One trade at a time. At most 3 setups a day. Daily loss limit 2R. After 3 losses in a row, stop for 24 hours. [coded]
- Partial profit at TP1 (1R), then move the stop to breakeven. Take the rest at TP2/TP3. Whether partials improve results is [unproven].
- Trailing: only behind new 1H swing points, never tighter than the last swing. [subjective, unproven]
- Close or reduce before the Friday close. Never hold through high-impact news without a deliberate decision.

## 11. No-trade conditions (any one is enough)
No clear 4H direction or wrong location (buying premium, selling discount) · ranging 4H without a zone reversal · no meaningful liquidity event · no displacement · no structural confirmation · no OB · poor entry location or price far from entry · stop too wide · less than 1:2 · 4H/1H disagreement · high-impact USD/EUR news within 30 minutes · rollover 12:45 to 2:00 AM Nairobi · Friday close · excessive spread or poor execution · daily limits reached.

## 12. Pre-trade checklist (Ren stores it with every setup)
1. 4H structure and location read.  2. Buying in discount or selling in premium.  3. 1H sweep at a meaningful level.  4. 1H displacement.  5. BOS (continuation) or CHOCH (reversal).  6. OB identified.  7. FVG with the move (nice to have).  8. 15m retrace into the zone.  9. 15m BOS or rejection.  10. Stop beyond structural invalidation.  11. Target at opposing liquidity, 1:2 or better.  12. Position size calculated from real broker specs.  13. No news, rollover or Friday-close conflict.  14. Reason written down.

## 13. Grading
- **A+**: every item (OB with FVG, 15m BOS, continuation at a 4H zone). Confidence label 80 (a rule-of-thumb, not a probability).
- **B**: exactly one thing missing (no FVG, or rejection instead of BOS, or no 4H zone for a continuation). Reversals always carry one missing item. Label 55.
- Two or more missing, or any rule failing = no trade.

## 14. Post-trade journal template
Date/time (Nairobi) · pair · direction · category · grade · 4H structure and location · swept level · displacement/BOS-CHOCH · OB/FVG · entry/stop/target · planned R · result in R · did I follow every rule? · what the chart did after · mistakes (entry, stop, management) · screenshot link. Ren fills the first group automatically; Yorn adds the last four.

## 15. Backtesting procedure (not built yet)
1. Fix the rules and thresholds BEFORE looking at results; write them down.
2. Mark every qualifying setup on historical charts bar by bar, using only information available at that time (no hindsight).
3. Test continuation and reversal separately, XAU/USD and EUR/USD separately.
4. Record entry, stop, target, result in R, spread assumption.
5. Need at least 30 to 50 trades per category before judging; 100+ is better. Then test on a different period (out-of-sample).
6. Do not tune a threshold until a result looks good: that is curve fitting.
Ren's own journal and review_performance track live suggestions the same way; they are a forward test, not a backtest.

### 15b. Testing the four categories separately
Backtest and forward-test each category on its own, never pooled: (1) liquidity-sweep reversal, (2) continuation with a sweep, (3) momentum continuation without a sweep, (4) breakout and retest (currently folded into continuation, so test it separately only after (2) and (3) have data). For each compare: win rate, average R, expectancy, maximum drawdown in R, number of valid setups, XAU/USD vs EUR/USD, and trending vs ranging conditions (4H structure at entry). Ren tags every suggestion `reversal`, `continuation` or `momentum`, and the Journal and the review split by those tags and by pair. Nothing here is assumed profitable until the data says so.

## 16. Performance metrics
Win rate · average R · expectancy (win% x avg win R - loss% x avg loss R) · profit factor · maximum drawdown in R · longest losing streak · results by category, grade, pair, session. Report none of them with fewer than 30 trades, and never invent numbers.

## 17. Output format for a suggestion
Pair, direction, type, confidence/grade, 4H context, 1H event, OB/FVG, 15m trigger, entry/stop/TP1-3, RR, strategies used, tags, missing items, position-size reminder, invalidation, "Awaiting Yorn approval."

## 18. Timezones (Nairobi)
TradingView forex 4H closes: 1, 5, 9 AM and 1, 5, 9 PM. Exness MT5 server is GMT+0, so its 4H closes are at 3, 7, 11 AM and 3, 7, 11 PM. Ren states which feed it used (Twelve Data).

## 19. Tags
`h1_sweep`, `liq_sweep_ssl`, `liq_sweep_bsl`, `displacement`, `bos_h1`, `choch`, `ob`, `fvg`, `h4_zone`, `bos_15m`, `rejection`, `continuation`, `reversal`, `momentum`, `no_sweep`, `a_plus`. (Older trades keep `sd_zone_*`, `trendline` from playbook v2.)

## 20. Quiz bank (seeds for Quiz mode; escalate in difficulty)
1. (Easy) Price wicks 3 pips under equal lows and closes back above them. Sweep or breakout? -> Sweep.
2. (Easy) 4H bullish, price in premium. Which side is allowed? -> Wait for discount; no continuation buy.
3. (Medium) A 1H candle closes above the last lower high after a sweep of equal lows, 4H is bearish. BOS or CHOCH? -> CHOCH, so a reversal, only valid at a 4H demand zone.
4. (Medium) Where is the bullish OB? -> The last bearish candle before the displacement.
5. (Hard) Price retraces to the OB, wicks into it, no confirmation, keeps falling. Enter? -> No: touching is not confirmation; if a 15m close goes through the OB far side the block failed.
6. (Hard) Stop is 2.2 1H ATR wide to reach a 1:2. Take it? -> No, skip: stop too wide.


## Grade C and open-trade limit (added after the audit)
- Grade C (switched off by default since backtests showed it losing in both halves of 2025-2026; set `maxMissing` to 2 to allow it): for continuation and reversal, two soft confirmations (FVG, 15m BOS, 4h zone; a reversal already counts as one) may be missing (`maxMissing` 2; the default is now 1). It is a low-confidence suggestion (confidence 40) that Yorn can approve or skip. Hard requirements (sweep, displacement, break of structure, OB, stop, real target, net RR) are never waived. C has no evidence behind it: the backtest reports grades separately so it can be judged.
- Open trades: at most 2 approved or live at once (`RULES.maxOpenTrades` in guards.js), never 2 on the same pair, so no hedging. Daily limits are unchanged (3 setups, -2R, pause after 3 losses). The backtester replays each pair separately, so it applies the one-per-pair rule but not the 2-trade portfolio cap.

## Confirmation rule (changed after backtests)

Ren now requires a 15m break of structure (`confirmMode: 'bos'`). A rejection candle alone no longer confirms an entry. On about 480 hypothetical trades from Twelve Data history (2023 to 2026), rejection-only entries won 22% and 28% in two separate periods (break-even is about 33%, more with costs), while entries with a BOS were roughly break-even. This removes a measured loser; it does not prove an edge. Ren will signal rarely (about 5 setups a year across Gold and EUR/USD in the backtests). Set `confirmMode` to `either` in strategyConfig.js (or REN_STRATEGY_CONFIG) to restore the old rule.
