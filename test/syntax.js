// Every file must at least parse: some are only loaded when a timer or a command needs them.
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
for (const dir of ['.', 'backtest', 'scripts', 'research'].map(d => path.join(root, d)).filter(d => fs.existsSync(d)))
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) execFileSync(process.execPath, ['--check', path.join(dir, f)], { stdio: 'inherit' });
console.log('syntax ok');
