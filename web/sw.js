// Service Worker: el "shell" de la app se cachea para arrancar aunque el origen de instalación no esté
// disponible (p. ej. instalada por USB y usada por Wi-Fi). La API NUNCA se cachea.
const VERSION = 'brepodeck-v0.2.0'; // = versión del agente (agent/package.json)
const SHELL = [
  '/', '/index.html', '/manifest.webmanifest', '/css/app.css', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png',
  '/js/main.js', '/js/api.js', '/js/keystore.js', '/js/util.js', '/js/icons.js', '/js/charts.js', '/js/ui.js', '/js/state.js', '/js/widgets.js',
  '/js/views/dashboard.js', '/js/views/deck.js', '/js/views/apps.js', '/js/views/markets.js', '/js/views/agenda.js',
  '/js/views/diagnostics.js', '/js/views/assistant.js', '/js/views/settings.js', '/js/views/pair.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  // Red primero (para recibir actualizaciones del PC), caché si no hay red.
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok && SHELL.includes(url.pathname)) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || (e.request.mode === 'navigate' ? caches.match('/index.html') : Response.error()))),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow('/#/diagnostics'))));
});
