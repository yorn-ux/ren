// Ren service worker: lets the app be installed and shows notifications.
// It deliberately caches nothing, so signed-in pages are never served stale or to the wrong person.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

const OFFLINE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ren</title>'
  + '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#111114;color:#f3f3f6;font-family:system-ui,sans-serif;text-align:center;padding:24px">'
  + '<div><svg width="72" height="72" viewBox="0 0 512 512" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="52"><path d="M164 388V130h104a74 74 0 0 1 0 148H164" stroke="#f3f3f6"/><path d="M256 282l92 106" stroke="#e11d48"/><circle cx="382" cy="132" r="30" fill="#e11d48"/></svg><h1 style="letter-spacing:.3em">RE<span style="color:#e11d48">N</span></h1><p style="color:#8b8b97">No connection. Ren will be back when you are online.</p></div>';

self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});

self.addEventListener('push', e => {
  let data = {};
  try { data = e.data.json(); } catch { data = { title: 'Ren', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(data.title || 'Ren', {
    body: data.body || '',
    icon: '/icons/icon-192.png?v=2',
    badge: '/icons/badge.png?v=2',
    tag: data.tag || 'ren',
    renotify: true,
    data: { url: data.url || '/' },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => new URL(c.url).origin === self.location.origin);
    if (open) { open.focus(); return open.navigate(url); }
    return self.clients.openWindow(url);
  }));
});
