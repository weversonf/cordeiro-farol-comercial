/* Service Worker – App Shell & Offline-First (Grupo Cordeiro) */
const CACHE_NAME = "gc-orcamentos-v3";
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/styles.css",
  "./js/assets.js",
  "./js/offline-db.js",
  "./js/premissas.js",
  "./js/modelos-proposta.js",
  "./js/app.js",
  "./js/animacoes.js",
  "./data/db.json",
  "./assets/img/logo-cordeiro-branca.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // Em localhost/127.0.0.1 ou API/db.json: Network-first com fallback em cache
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (isLocal || url.pathname.includes("/api/") || url.pathname.endsWith("/data/db.json")) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone));
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // App Shell: Cache-first com atualização em segundo plano
  event.respondWith(
    caches.match(req).then((cached) => {
      const fetched = fetch(req)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone));
          }
          return res;
        })
        .catch(() => cached);
      return cached || fetched;
    })
  );
});
