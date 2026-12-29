const { weeklyRegime } = require('../research/weeklyEma');
let pass = 0, fail = 0;
const ok = (c, name) => { if (c) pass++; else { fail++; console.log('FAIL', name); } };
const start = Date.parse('2026-01-05T00:00:00Z') / 1000;        // a Monday
const days = (weeks, price) => Array.from({ length: weeks * 7 }, (_, i) => ({ t: start + i * 86400, close: price(Math.floor(i / 7)) })).filter(c => ![0, 6].includes(new Date(c.t * 1000).getUTCDay()));
const monday = w => start + w * 7 * 86400 + 3600;

const up = weeklyRegime(days(30, w => 100 + w));
ok(up(monday(19)).length === 0, 'fewer than 20 finished weeks: no trades');
ok(up(monday(20))[0] === 'BUY' && up(monday(29))[0] === 'BUY', 'rising weeks allow buys only');
ok(weeklyRegime(days(30, w => 200 - w))(monday(25))[0] === 'SELL', 'falling weeks allow sells only');
// the running week is not used: a crash in week 25 changes nothing until it has closed
const crash = weeklyRegime(days(30, w => (w >= 25 ? 10 : 100 + w)));
ok(crash(monday(25) + 4 * 86400)[0] === 'BUY' && crash(monday(26))[0] === 'SELL', 'no look-ahead');
ok(up(monday(40)).length === 0, 'old daily data allows nothing');
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
