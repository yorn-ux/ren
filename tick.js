// The keep-alive "tick". A free web host sleeps when nobody visits. An outside timer (for example
// cron-job.org or UptimeRobot) opens /tick every few minutes: that wakes Ren if it was asleep,
// then runs whatever is due. Each job guards itself, so calling this often is cheap.
const { runScanIfDue, lastScan } = require('./scheduler');
const { checkReminders } = require('./reminders');
const { announceMorning } = require('./briefing');
const { runBriefing } = require('./watches');
const { runJobs } = require('./jobs');

let lastTickAt = 0;

function tick() {
  lastTickAt = Date.now();
  const run = (name, fn) => Promise.resolve().then(fn).catch(err => console.log(`Tick: ${name} failed: ${err.message}`));
  // Not awaited: a scan can take minutes and the timer should get its answer straight away.
  run('scan', runScanIfDue);
  run('reminders', () => checkReminders());
  run('morning briefing', () => announceMorning());
  run('news', () => runBriefing());
  run('timed alerts', () => runJobs());
}

const status = () => ({ lastTickAt: lastTickAt || null, lastScanAt: lastScan() || null });

module.exports = { tick, status };
