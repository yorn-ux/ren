# Runs both order handlings on the observed data and keeps every trade.   sh research/baseline.sh
mkdir -p research/logs
for set in "XAUUSD_M5_2024 XAU/USD" "XAUUSD_M5_2025 XAU/USD" "XAUUSD_M5 XAU/USD" "US100_M5 US100"; do
  name=${set% *}; symbol=${set#* }
  if [ ! -f data/$name.csv ]; then echo "missing data/$name.csv, skipped"; continue; fi
  echo "===== $name corrected"
  node backtest/smc.js data/$name.csv $symbol --trades research/logs/$name-corrected.csv --sensitivity | tee research/logs/$name-corrected.txt
  echo "===== $name original"
  node backtest/smc.js data/$name.csv $symbol --original-fills --trades research/logs/$name-original.csv > research/logs/$name-original.txt
  grep -A1 "^$symbol\$" research/logs/$name-original.txt
done
