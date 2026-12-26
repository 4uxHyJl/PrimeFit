/* PrimeFit service worker — офлайн-режим.
   Оболочка приложения кэшируется сразу, видео — по факту первого просмотра. */

const VERSION = 'v1.23.0';
const CACHE = 'primefit-' + VERSION;

// Оболочка: без этого приложение не откроется офлайн. Видео здесь намеренно нет (19 МБ).
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './chart.umd.min.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => Promise.all(SHELL.map(url =>
        // отдельный add на каждый файл: отсутствие одного не ломает установку
        cache.add(url).catch(() => console.warn('[SW] не удалось закэшировать', url))
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

function isHTML(request) {
  if (request.mode === 'navigate') return true;
  const accept = request.headers.get('accept') || '';
  return accept.includes('text/html');
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Внешние адреса не трогаем — отдаём браузеру как есть.
  if (url.origin !== self.location.origin) return;

  // HTML и манифест — network-first: правки видны сразу, офлайн берётся кэш.
  if (isHTML(request) || url.pathname.endsWith('manifest.json')) {
    event.respondWith(
      fetch(request)
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match(request).then(hit => hit || caches.match('./index.html')))
    );
    return;
  }

  // Остальное — cache-first: мгновенная загрузка, докэширование на лету.
  event.respondWith(
    caches.match(request).then(hit => {
      if (hit) return hit;
      return fetch(request).then(response => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
        }
        return response;
      });
    })
  );
});

// Страница просит закэшировать файл целиком (например, видео перед просмотром).
// Обычный fetch видео идёт с Range и даёт 206 — такой ответ кэшировать нельзя,
// поэтому тянем файл отдельным запросом без Range.
self.addEventListener('message', event => {
  const data = event.data || {};
  if (data.type !== 'CACHE_URL' || !data.url) return;

  const url = new URL(data.url, self.location.origin);
  if (url.origin !== self.location.origin) return;

  const job = caches.open(CACHE).then(cache =>
    cache.match(url.href).then(hit => hit || cache.add(url.href))
  ).then(() => {
    if (event.source) event.source.postMessage({ type: 'CACHED', url: url.href });
  }).catch(() => {});

  if (event.waitUntil) event.waitUntil(job);
});
