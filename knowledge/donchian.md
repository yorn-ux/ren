# Donchian breakout, 1-hour chart (the live strategy)

- Buy when an hourly candle closes above the highest high of the previous 20 completed hours. Sell when it closes below the lowest low.
- Enter at the next hourly open.
- Stop: 2 times ATR(14) from the entry.
- No take profit. Close on an hourly close beyond the 10-hour channel in the other direction.
- One position per market at a time.

These are the starting numbers. Ren may switch between four fixed rule sets (20/10 with a 2 or 3 ATR stop, 40/20, 55/20) after at least 30 followed trades each.

Test result of the starting rules on Gold, 2022 to 2026, with costs: profit factor 1.12, below the pass mark of 1.20. Without the 10 best trades it lost. Never tested on Nasdaq. Demo only.
