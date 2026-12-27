# Yorn's day-trading playbook (version 4)

Markets: Gold (XAU/USD), EUR/USD, Nasdaq 100 (US100). Charts: 4h, 1h, 15m only. Not backtested: use demo.

## Terms
- HH/HL: higher highs and higher lows (uptrend). LH/LL: lower highs and lower lows (downtrend).
- BOS: a candle closes beyond a swing in the trend's direction.
- CHoCH: the first close beyond a swing against the current short-term move.
- Supply / demand: the area price left strongly, down or up.
- Order block: the last opposite candle before the strong move.
- FVG: a three-candle gap where the first and third wicks do not overlap.
- iFVG: an FVG that price closed right through; it then acts from the other side.
- Liquidity: stops resting beyond swing points, equal highs or lows, and yesterday's high or low.
- Liquidity sweep: a wick beyond such a level that closes back, and starts the move.

## Steps (buy; reverse for a sell)
1. 4h: HH/HL. LH/LL means sells only. If the 4h is unclear, the 1h HH/HL or LH/LL sets the bias (grade B
   at most). A clear 4h always wins.
2. 1h: price breaks structure with a strong candle. Mark the order block inside the demand zone, and any FVG.
3. Any fresh 1h supply or demand zone can also be traded. A failed zone flips: a 1h close through demand makes it
   supply, and the reverse. Flipped zones are traded with the 4h trend only. The zone must be fresh: only the current return.
4. 15m: price enters the zone. Wait for a bullish CHoCH to close.
5. Enter on the retrace into the 15m FVG, order block, iFVG or demand zone. Areas in the same place count as one.
6. Stop beyond the zone or sweep wick, whichever is further. Target the next liquidity, at least 1:2.

## Grades
Extras: (1) order block with an FVG, (2) major liquidity swept (equal highs/lows or yesterday's),
(3) buying in the lower half of the 4h range or selling in the upper half, (4) room for 1:3.

| Grade | Requirement | Risk |
|---|---|---|
| A+ | liquidity sweep and at least 3 extras | 0.5% |
| B | sweep with fewer extras, or no sweep but the 1h break left an FVG | 0.25% |

A trendline is only noted. It never raises a grade.

## Filters and management
- Gold and EUR/USD: 8am to 5pm London (11am to 8pm Nairobi in winter).
- Nasdaq: 9:30am to 2pm New York (5:30pm to 10pm Nairobi in winter).
- No new setups within 30 minutes before high-impact USD or EUR news.
- At 1:1.5 close half and move the stop to entry. Close by 11pm.
- Maximum 3 open trades, one per market. 3 new setups a day.
- Stop for the day at -2R. Pause 24 hours after 3 losses in a row.
- A 15m close beyond the zone cancels the idea.

## Journal
Record grade, sweep or no sweep, and result in R. After at least 50 trades compare average R. If B setups without a
sweep are at zero or below after costs, remove them.
