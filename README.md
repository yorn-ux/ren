# Ren

An AI research agent for Gold (XAU/USD) and GBP/USD. It checks supply/demand
zones, failed zones and fair value gaps, filters them by trend, RSI, ADX and
freshness, and explains each setup. It suggests only; it places no trades.

## Run it

```
npm install
copy .env.example .env      (macOS/Linux: cp .env.example .env)
npm start
```

Fill in the keys in `.env`, then open http://localhost:3000.

## Using it

- Pick a market, or type `gold`, `gbp` or `scan` to the agent.
- Approve or reject setups in the Setups panel.
- Ren also scans every hour and sends desktop notifications
  (Windows, or Android through Termux:API).
