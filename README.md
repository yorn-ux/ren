# Ren

A personal assistant with memory, and a market research agent for Gold (XAU/USD)
and EUR/USD. Ren reads only the 4h, 1h and 15m charts: 4h sets the bias, 1h confirms structure and trendline, and the 15m gives a zone entry with a tight stop. A setup needs all of these: a break of
structure, a holding trendline, a supply or demand zone respected (or failed and
retested) and a liquidity sweep. It suggests only; it places no trades.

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
- Ask about gold or the euro, or ask for a scan.
- "Remind me to submit my assignment Friday 5pm, and a day before." See Tasks.
- "Search for internships in Kenya." For a daily check: "Every morning, watch
  for junior developer jobs." See News (up to 3 watches, from 07:00).
- Reminders and briefings only run while Ren is running.
- Approve or reject setups in the Setups panel.
- Ren also scans every hour and sends desktop notifications
  (Windows, or Android through Termux:API).

## Privacy

Memory and chat history are stored in `ren.db` on your computer. Each message,
recent chat and your saved facts are sent to Groq to produce a reply. Voice
recordings are sent to Groq to be transcribed and are not saved by Ren. Some
browser voices are generated online. Do not
share passwords or ID numbers. The dashboard only accepts this computer.

## Backup brain (optional)

Add `GEMINI_API_KEY` to `.env` (free key from Google AI Studio). If Groq fails or hits its limit, Ren answers with Gemini and switches back when Groq recovers. Web search stays Groq-only. Without a key Ren works exactly as before. Free-tier Gemini content may be used by Google to improve its products.
