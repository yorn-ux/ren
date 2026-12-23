// Times when Ren makes no new setups: the broker rollover (12:45 to 2:00 AM Nairobi) and late on Friday (from 20:00 Nairobi).
// Shared by the live brain and the backtester so both follow the same rule.
const NAIROBI_OFFSET_MS = 3 * 3600000;
function clockBlock(now = new Date()) {
  const n = new Date(now.getTime() + NAIROBI_OFFSET_MS);               // read the UTC fields of the shifted date as Nairobi time
  const minutes = n.getUTCHours() * 60 + n.getUTCMinutes();
  if (minutes >= 45 && minutes < 120) return 'the broker rollover (12:45 to 2:00 AM Nairobi) has spreads that are too wide and unreliable';
  if (n.getUTCDay() === 5 && n.getUTCHours() >= 20) return 'it is late on Friday, close to the weekend close';
  return null;
}
module.exports = { clockBlock };
