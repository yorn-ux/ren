# Ren

A personal assistant with memory, and a market research agent for Gold (XAU/USD) and the Nasdaq 100 (US100).
Ren follows the Smart Money Concepts playbook in `knowledge/master-playbook.md`, coded in `smc.js` as playbook v5:
daily, 4h and 1h for structure and liquidity, a 15m liquidity sweep, then a 5m change of character with displacement
and the fair value gap or order block it leaves. Setups are scored out of 100; only A (80+) and A+ (90+) are suggested.
It suggests only; it places no trades. **Backtests show no demonstrated edge. Use a demo account.** Nasdaq is suspended. See `research/AUDIT.md`
and `research/PROTOCOL.md`.

## Trading rules and limits

Defaults are in `smcConfig.js` and are enforced on the server:

- Gold only for now (US100 is suspended). At most 2 approved trades per market per day and 4 in total.
- Risk 0.25% per trade (0.5% maximum). Stops for the day at 0.75% lost or 2 losses in a row, for the week at 2%.
- At least 1:2 to real opposing liquidity. No new setups 15 minutes either side of high-impact USD news (30 for FOMC).

To change a value without editing code, set `REN_SMC_CONFIG` to JSON, for example `{"risk":{"maxDailyLossPct":0.5}}`.
`REN_ENGINE=v4` switches back to the previous 4h/1h/15m rules (the daily limits still apply).

Lot size is calculated only from your broker's tick size, tick value, minimum lot and lot step. Ask Ren.
Ren also writes a daily report at 23:00 Nairobi on weekdays.

## Backtest the rules

Needs 5-minute candles (`data/` must exist):

```
node backtest/fetch.js XAU/USD 2026-01-01 2026-12-31 data/XAUUSD_M5.csv 5m
node backtest/fetch.js US100   2026-01-01 2026-12-31 data/US100_M5.csv 5m
node backtest/smc.js data/XAUUSD_M5.csv XAU/USD
node backtest/smc.js data/US100_M5.csv US100
node backtest/smc.js data/XAUUSD_M5.csv XAU/USD data/US100_M5.csv US100
```

Use `--from` and `--to` to keep some months aside: tune on one period, check on another. The backtest does not include
the news filter, changing spreads or approval delay.
`--trades out.csv` writes every trade, `--sensitivity` reruns with costs at 0x to 2x, and `--original-fills`
reproduces the results from before the execution audit.

## Run it

```
npm install
copy .env.example .env      (macOS/Linux: cp .env.example .env)
npm start
```

Fill in the keys in `.env`, then open http://localhost:3000.

To have Ren start when you sign in to Windows, run `npm run autostart`
(`npm run autostart:off` to stop).

## Using it

- Hold **Hold to talk**, speak and release. Ren reads replies aloud; the
  **Voice on** button mutes it. Use Chrome or Edge.
- **Brief me** reads your markets, setups, deadlines and news. It appears on your
  first visit each morning and is read once you click the page.
- Just talk to Ren. It saves lasting facts about you. Ask it to forget
  something, or type `memory` and `forget 3` in the terminal.
- Ask about gold or the Nasdaq, or ask for a scan.
- "Remind me to submit my assignment Friday 5pm, and a day before." See Tasks.
- "Search for internships in Kenya." For a daily check: "Every morning, watch
  for junior developer jobs." See News (up to 3 watches, from 07:00).
- Reminders and briefings only run while Ren is running.
- Approve or reject setups in the Setups panel.
- Ren also scans every 15 minutes and sends desktop notifications
  (Windows, or Android through Termux:API).

## Install and notifications
Ren is an installable web app. On Android (Chrome) or Windows (Chrome or Edge) open Ren, go to Settings, and use "Install Ren as an app" (or the browser menu, Install app). On iPhone, use Safari's Share, then Add to Home Screen.

Notifications: open Settings, then App and notifications, then "Turn on notifications on this device". Each person turns it on for their own devices, and alerts go only to that person. Setups, entry alerts, trade results, reminders and the morning briefing can each be switched off. Notifications need Ren running somewhere that is awake (your computer, or a host that does not sleep), and a secure address when hosted online. Signing out removes the device.

## Database (Neon or local)
By default Ren keeps its data in a local file, `ren.db`. To use a Neon Postgres database instead, put its connection string in `.env` as `DATABASE_URL`. Ren then uses Neon everywhere, so your laptop, phone and hosted copy all share the same data, and nothing is lost when a host restarts. Remove the line to go back to the local file.

To copy your existing local data into Neon (safe to run twice):

    node scripts/import-to-neon.js

## Accounts and billing
The first person to open Ren creates the first account, which becomes the admin. The admin adds one more user in Settings (limit set by `MAX_USERS`, default 2). Each account has its own chat history, memory, reminders, watches and trade setups; nobody, including the admin, sees another account's chat or trades. Passwords are stored only as salted hashes. Five wrong passwords lock a username for 15 minutes. Forgotten password: the admin resets it in Settings.

Billing is manual and simple. Free accounts get a daily chat allowance (`FREE_DAILY_MESSAGES`); Pro is unlimited for 30 days. A user pays you outside Ren (for example M-Pesa), enters the payment code in Settings, and you confirm it there after checking your own statement. Ren never handles payments.

## Privacy

Memory and chat history are stored in `ren.db` on your computer. Each message,
recent chat and your saved facts are sent to Groq to produce a reply. Voice
recordings are sent to Groq to be transcribed and are not saved by Ren. Some
browser voices are generated online. Do not
share passwords or ID numbers. The dashboard only accepts this computer.

## Backup brain (optional)

Add `GEMINI_API_KEY` to `.env` (free key from Google AI Studio). If Groq fails or hits its limit, Ren answers with Gemini and switches back when Groq recovers. Web search stays Groq-only. Without a key Ren works exactly as before. Free-tier Gemini content may be used by Google to improve its products.

## Keeping Ren awake on Render's free tier

Render's free web service sleeps after 15 minutes without visitors. Ren has two settings for this:

1. In Render, open your service, then Settings, and set **Health Check Path** to `/health`. This page touches nothing and costs no database time.
2. In Render, open Environment and add `TICK_KEY` with a long random phrase. Keep it private. Never paste it in chat.
3. Make a free job at cron-job.org or UptimeRobot that opens `https://YOUR-ADDRESS/tick?key=THE-VALUE` every 5 minutes.

Each call wakes the service and runs whatever is due: the market scan (at most every 14 minutes, and only while a market is open), reminders, the morning message and the news briefing. If Render restarts the service, the next call catches up.

Limits to know about:
- The free tier is not a guarantee. Render may still restart or pause a free service.
- A cold start takes about a minute. The first call after a sleep can be slow.
- Free instance hours are 750 a month per workspace. One always-awake service uses about 720.
- Neon's free plan gives 100 compute hours a month. Ren skips closed markets and does not poll the database while idle, so it can sleep between jobs.

Admins can see when the timer last called in Settings, under Keep-awake.

## The pages

Settings, Memory, News, Journal, Trade suggestions and Chat follow the design mockups.

- **Trade suggestions:** a list of setups (Pending, Approved, Closed) and a detail panel with the price line, the zone, the swept liquidity, entry, stop, TP1 and TP2, the bias and what would invalidate the setup. Ren still only suggests; you press Approve.
- **Journal:** win rate, average reward to risk, trades, net R, an equity curve, recent trades and win rate by strategy for the last 30 days. Ren says plainly when the sample is too small.
- **News:** the next high-impact USD event with a countdown, today's calendar (or the whole week), Ren's read and headlines. The calendar comes from a free public weekly feed. Set `CALENDAR_URL` to use a different feed. If the feed is down, the page says so.
- **Memory:** your saved facts in cards, with search, edit, forget, export and "forget a topic". Ren reads at most 80 facts each time.
- **Settings:** alert before high-impact news (30 minutes before), Friday weekend-close reminder, optional evening summary, your risk per trade (a rule Ren repeats; Ren never sees your balance), connections status and a motion background. "Manual approval" and "Rollover protection" are built-in rules and cannot be switched off. These alerts reach your phone or computer only after you turn on notifications on that device.

## What Ren learns from its suggestions

Ren follows every setup it suggests, whether you approve it, reject it or ignore it. When one hits the stop or the target you get a short note saying what price did and whether the daily, 4-hour and 1-hour charts agreed. Ask Ren "what did you learn?" for the totals. It never changes its own rules, and fewer than 10 results in a group is noise.

## Donchian Breakout 1H (research only)

A separate, frozen test in `donchian/`: backtest only, not connected to Ren's suggestions, scheduler or any execution. See `donchian/README.md`.

