/* SpendLens service worker — network-first with cache fallback (offline shell) */
'use strict';

const CACHE_NAME = 'spendlens-v1';
const APP_SHELL = [
  '.',
  'index.html',
  'styles.css',
  'app.js',
  'engine.js',
  'manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .catch(() => { /* partial precache is fine — fetch handler covers the rest */ })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Only cache same-origin GETs — never touch Apps Script / Gmail / Drive traffic
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        // Fresh response — refresh the cache copy for next offline use
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME)
            .then((cache) => cache.put(req, copy))
            .catch(() => { /* quota errors are non-fatal */ });
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((hit) => {
          if (hit) return hit;
          // SPA-style fallback for navigation requests while offline
          if (req.mode === 'navigate') return caches.match('index.html');
          return Response.error();
        })
      )
  );
});