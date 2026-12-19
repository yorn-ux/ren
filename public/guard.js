// Sends the browser to the login page when the session has ended, and tells the
// other scripts who is signed in (window.REN_NAME).
(() => {
  const original = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const r = await original(...args);
    if (r.status === 401 && !String(args[0]).startsWith('/api/auth/')) location.href = '/login';
    return r;
  };
  window.REN_NAME = 'there';
  window.renReady = original('/api/me').then(r => r.json()).then(d => {
    if (d.user) window.REN_NAME = d.user.name;
    window.REN_ME = d;
    return d;
  }).catch(() => null);
  // Installing the app and notifications need the service worker.
  if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); window.renInstall = e; window.dispatchEvent(new Event('ren-install-ready')); });
  window.addEventListener('appinstalled', () => { window.renInstall = null; window.dispatchEvent(new Event('ren-install-ready')); });
})();
