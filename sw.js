const CACHE_NAME = 'farol-cordeiro-shell-v20261217h';
const SHELL_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/assets/img/logo-cordeiro-branca.png',
  '/assets/img/logo-cordeiro-icon.png',
  '/assets/img/pwa-icon-192.png',
  '/assets/img/pwa-icon-512.png',
  '/assets/img/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL_ASSETS).catch(() => {}))
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Nunca cacheia rotas de API (DW / Auth sempre ao vivo)
  if (url.pathname.startsWith('/api/')) return;

  // Network-first para navegação e assets (sempre pega versão nova quando online, cai para cache se offline)
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put('/', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
