// Every suggestion is followed, explained and kept, even after the trade row is deleted.
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ren-review-')), 'r.db');
delete process.env.DATABASE_URL;
const db = require('../db');
const { analyse, updateReviews, reviewSummary } = require('../tradeReview');
let pass = 0, fail = 0; const ok = (c, m, x) => { if (c) pass++; else { fail++; console.log('FAIL', m, x || ''); } };
const t0 = Date.parse('2026-12-21T10:00:00Z') / 1000;
const bar = (i, o, h, l, c) => ({ time: t0 + i * 300, open: o, high: h, low: l, close: c });
const context = JSON.stringify({ strategy: 'playbook-v5', bias: 'D1 bearish, H4 bullish, H1 bullish', grade: 'A', session: 'London' });
const buy = { name: 'Gold', direction: 'BUY', entry: 100, stop_loss: 98, take_profit: 104, created_at: '2026-12-21 10:00:00', context };
const flat = bar(0, 100.5, 101, 100.4, 100.6), fill = bar(1, 100.6, 100.7, 99.8, 100);

const win = analyse(buy, [flat, fill, bar(2, 100, 102, 99, 101), bar(3, 101, 104.5, 100.5, 104)]);
ok(win.result === 'win' && win.r === 2 && win.mae === 0.5, 'win with its adverse move', JSON.stringify(win));
const straight = analyse(buy, [flat, fill, bar(2, 100, 100.2, 97.5, 98)]);
ok(straight.result === 'loss' && straight.mfe === 0 && !straight.done, 'loss stays open for the 24h check', JSON.stringify(straight));
const swept = analyse(buy, [flat, fill, bar(2, 100, 102.5, 99, 102), bar(3, 102, 102, 97.5, 98), bar(4, 98, 105, 98, 104)]);
ok(swept.mfe === 1.25 && swept.targetAfterStop && swept.done, 'stop swept then target', JSON.stringify(swept));
ok(analyse(buy, [flat, bar(1, 101, 104.5, 100.8, 104)]).result === 'not_filled', 'target without a fill');
ok(analyse(buy, [flat]) === null, 'nothing to say yet');
ok(analyse(buy, [bar(20, 100, 101, 99, 100)]).result === 'no_data', 'candles that start too late are not guessed from');

(async () => {
  await db.ready;
  const id = await db.insert("INSERT INTO trades (user_id, symbol, name, direction, entry, stop_loss, take_profit, status, context, created_at) VALUES (1, 'XAU/USD', 'Gold', 'BUY', 100, 98, 104, 'rejected', ?, '2026-12-21 10:00:00')", context);
  await updateReviews({ candlesFor: async () => [flat] });
  await db.run('DELETE FROM trades WHERE id = ?', id);
  const day = [flat, fill, bar(2, 100, 100.2, 97.5, 98)];
  const first = await updateReviews({ candlesFor: async () => day });
  ok(first.length === 1 && /almost straight/.test(first[0].text) && /D1 did not agree/.test(first[0].text), 'lesson after the trade row is gone', JSON.stringify(first));
  ok((await updateReviews({ candlesFor: async () => [...day, bar(300, 98, 99, 97, 98)] })).length === 0, 'announced once');
  const s = await reviewSummary(1);
  ok(s.skipped.losses === 1 && s.taken.results === 0 && s.howLossesHappened.wentStraightToStop === 1, 'summary counts it as skipped', JSON.stringify(s));
  console.log(`${pass} passed, ${fail} failed`); process.exitCode = fail ? 1 : 0;
  await db.close();
})();
