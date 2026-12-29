# Stage A of research/PROTOCOL.md: Gold 2022 and 2023, without and with the weekly filter. Run once.
set -e
M5=data/XAUUSD_M5_2022_2023.csv
D1=data/XAUUSD_D1_2019_2023.csv
[ -f $M5 ] || node backtest/fetch.js XAU/USD 2022-01-01 2023-12-31 $M5 5m
[ -f $D1 ] || node backtest/fetch.js XAU/USD 2019-01-01 2023-12-31 $D1 1d
mkdir -p research/logs
echo "===== without filter"
node backtest/smc.js $M5 XAU/USD --sensitivity --trades research/logs/stage-a-unfiltered.csv | tee research/logs/stage-a-unfiltered.txt
echo "===== with weekly 20 EMA filter"
node backtest/smc.js $M5 XAU/USD --weekly-ema $D1 --sensitivity --trades research/logs/stage-a-filtered.csv | tee research/logs/stage-a-filtered.txt
