/* PrimeFit service worker вЂ” РѕС„Р»Р°Р№РЅ-СЂРµР¶РёРј.
   РћР±РѕР»РѕС‡РєР° РїСЂРёР»РѕР¶РµРЅРёСЏ РєСЌС€РёСЂСѓРµС‚СЃСЏ СЃСЂР°Р·Сѓ, РІРёРґРµРѕ вЂ” РїРѕ С„Р°РєС‚Сѓ РїРµСЂРІРѕРіРѕ РїСЂРѕСЃРјРѕС‚СЂР°. */

const VERSION = 'v1.27.2';
const CACHE = 'primefit-' + VERSION;

// РћР±РѕР»РѕС‡РєР°: Р±РµР· СЌС‚РѕРіРѕ РїСЂРёР»РѕР¶РµРЅРёРµ РЅРµ РѕС‚РєСЂРѕРµС‚СЃСЏ РѕС„Р»Р°Р№РЅ. Р’РёРґРµРѕ Р·РґРµСЃСЊ РЅР°РјРµСЂРµРЅРЅРѕ РЅРµС‚ (19 РњР‘).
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
        // РѕС‚РґРµР»СЊРЅС‹Р№ add РЅР° РєР°Р¶РґС‹Р№ С„Р°Р№Р»: РѕС‚СЃСѓС‚СЃС‚РІРёРµ РѕРґРЅРѕРіРѕ РЅРµ Р»РѕРјР°РµС‚ СѓСЃС‚Р°РЅРѕРІРєСѓ
        cache.add(url).catch(() => console.warn('[SW] РЅРµ СѓРґР°Р»РѕСЃСЊ Р·Р°РєСЌС€РёСЂРѕРІР°С‚СЊ', url))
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
  // Р’РЅРµС€РЅРёРµ Р°РґСЂРµСЃР° РЅРµ С‚СЂРѕРіР°РµРј вЂ” РѕС‚РґР°С‘Рј Р±СЂР°СѓР·РµСЂСѓ РєР°Рє РµСЃС‚СЊ.
  if (url.origin !== self.location.origin) return;

  // HTML Рё РјР°РЅРёС„РµСЃС‚ вЂ” network-first: РїСЂР°РІРєРё РІРёРґРЅС‹ СЃСЂР°Р·Сѓ, РѕС„Р»Р°Р№РЅ Р±РµСЂС‘С‚СЃСЏ РєСЌС€.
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

  // РћСЃС‚Р°Р»СЊРЅРѕРµ вЂ” cache-first: РјРіРЅРѕРІРµРЅРЅР°СЏ Р·Р°РіСЂСѓР·РєР°, РґРѕРєСЌС€РёСЂРѕРІР°РЅРёРµ РЅР° Р»РµС‚Сѓ.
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

// РЎС‚СЂР°РЅРёС†Р° РїСЂРѕСЃРёС‚ Р·Р°РєСЌС€РёСЂРѕРІР°С‚СЊ С„Р°Р№Р» С†РµР»РёРєРѕРј (РЅР°РїСЂРёРјРµСЂ, РІРёРґРµРѕ РїРµСЂРµРґ РїСЂРѕСЃРјРѕС‚СЂРѕРј).
// РћР±С‹С‡РЅС‹Р№ fetch РІРёРґРµРѕ РёРґС‘С‚ СЃ Range Рё РґР°С‘С‚ 206 вЂ” С‚Р°РєРѕР№ РѕС‚РІРµС‚ РєСЌС€РёСЂРѕРІР°С‚СЊ РЅРµР»СЊР·СЏ,
// РїРѕСЌС‚РѕРјСѓ С‚СЏРЅРµРј С„Р°Р№Р» РѕС‚РґРµР»СЊРЅС‹Рј Р·Р°РїСЂРѕСЃРѕРј Р±РµР· Range.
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
