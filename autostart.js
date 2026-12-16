// Start Ren when you sign in to Windows. "npm run autostart" turns it on,
// "npm run autostart:off" turns it off.
const fs = require('fs');
const path = require('path');

const startupFile = appData => path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'ren.cmd');

// A minimised window, so Ren's terminal messages are still there to read.
function startupScript(folder, node = process.execPath) {
  // In a .cmd file a literal % must be doubled.
  const safe = text => text.replace(/%/g, '%%');
  return ['@echo off', 'chcp 65001 >nul', `cd /d "${safe(folder)}"`, `start "Ren" /min cmd /k ""${safe(node)}" index.js"`, ''].join('\r\n');
}

function main(action) {
  if (process.platform !== 'win32' || !process.env.APPDATA) {
    console.log('Automatic start is only set up for Windows.');
    return;
  }
  const file = startupFile(process.env.APPDATA);

  if (action === 'off') {
    fs.rmSync(file, { force: true });
    console.log('Ren will no longer start when you sign in.');
  } else {
    fs.writeFileSync(file, startupScript(__dirname));
    console.log('Done. Ren will start, minimised, the next time you sign in to Windows.');
    console.log('If you move the ren folder, run "npm run autostart" again.');
  }
}

if (require.main === module) main(process.argv[2]);

module.exports = { startupScript, startupFile };
