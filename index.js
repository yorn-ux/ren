require('dotenv').config();
const readline = require('readline');
const { startScheduler } = require('./scheduler');
const { chat } = require('./assistant');
const { listFacts, forget } = require('./memory');
const { startReminders } = require('./reminders');
const { startBriefings } = require('./watches');
const { startMorning } = require('./briefing');
const { listPending, approveLatest, rejectLatest } = require('./approvals');
const db = require('./db');

// Starting the server here means it boots automatically with index.js.
require('./server');

// The console on this computer acts as the admin (the first account created).
async function handle(text) {
  const owner = db.prepare("SELECT id, name, username, role FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
  if (!owner) return console.log('Create the first account at http://localhost:3000 and then come back here.');
  const uid = owner.id;

  if (text.toLowerCase() === 'memory') {
    const facts = listFacts(uid);
    if (!facts.length) return console.log('Nothing saved yet.');
    return facts.forEach(x => console.log(`[${x.id}] ${x.content}`));
  }

  const erase = text.match(/^forget (\d+)$/i);
  if (erase) return console.log(forget(uid, erase[1]).forgotten ? 'Forgotten.' : 'No memory with that number.');

  if (text.toLowerCase() === 'pending') {
    const pending = listPending(uid);
    if (!pending.length) return console.log('No trades pending approval.');
    return pending.forEach(t => console.log(`[${t.id}] ${t.name} ${t.direction} @ ${t.entry} | SL ${t.stop_loss} | TP ${t.take_profit}`));
  }

  const decision = text.match(/^(approve|reject) (gold|eur(\/usd)?)$/i);
  if (decision) {
    const action = decision[1].toLowerCase() === 'approve' ? approveLatest : rejectLatest;
    const result = action(uid, decision[2]);
    return console.log(result.success ? `Done: ${result.trade.name} ${result.trade.direction}` : result.message);
  }

  try {
    console.log(`\nRen: ${(await chat(owner, text)).reply}\n`);
  } catch (err) {
    console.log(`Ren could not reply: ${err.message}`);
  }
}

function startConsole() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('\nTalk to Ren here or at http://localhost:3000 ("pending", "approve gold", "memory", "forget 3", "exit")\n');

  const ask = () => rl.question('> ', async input => {
    const text = input.trim();
    if (text.toLowerCase() === 'exit') process.exit(0);
    if (text) await handle(text);
    ask();
  });
  ask();
}

startScheduler();
startReminders();
startBriefings();
startMorning();
startConsole();
