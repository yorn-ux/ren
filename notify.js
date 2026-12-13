const { execFile } = require('child_process');

// Title and text travel in environment variables, so their content is never
// interpreted as part of a command.
const WINDOWS_TOAST = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$text = $xml.GetElementsByTagName('text')
$text.Item(0).AppendChild($xml.CreateTextNode($env:REN_TITLE)) | Out-Null
$text.Item(1).AppendChild($xml.CreateTextNode($env:REN_TEXT)) | Out-Null
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
`;

function report(err) {
  if (err) console.log('Notification failed:', err.message);
}

function notify(title, content) {
  if (process.platform === 'win32') {
    const env = { ...process.env, REN_TITLE: title, REN_TEXT: content };
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TOAST], { env }, report);
  } else {
    execFile('termux-notification', ['--title', title, '--content', content], report);
  }
}

module.exports = { notify };
