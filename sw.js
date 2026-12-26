/**
 * ReCam Service Worker (Phase 4)
 *
 * Intentionally does NOT cache HTML, JS, CSS, or /models/ inside Cache Storage
 * so stale app versions can never be served from Cache Storage.
 * Keeps only lightweight static PWA assets (manifest & icons) cached.
 */

const CACHE_NAME = 'recam-shell-v6';

const STATIC_ASSETS = [
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-maskable.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        STATIC_ASSETS.map((url) =>
          fetch(url, { cache: 'no-store' }).then((res) => {
            if (res.ok) return cache.put(url, res);
          })
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((oldKey) => caches.delete(oldKey))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Always use direct network requests for /api/, HTML, JS, CSS, and /models/
  // so live updates, model fetches, and Telegram alerts never serve stale cache.
  if (url.pathname.includes('/api/')) return;
  const isHtmlRequest =
    request.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/');
  if (isHtmlRequest) return;

  const isStaticIconOrManifest =
    url.pathname.endsWith('/manifest.json') || url.pathname.includes('/icons/');
  if (!isStaticIconOrManifest) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }))
  );
});
