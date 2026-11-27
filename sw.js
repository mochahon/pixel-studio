/* Pixel Studio service worker: app-shell cache for offline use.
 * Bump VERSION when app files change; old caches are cleaned on activate.
 * Project data lives in IndexedDB and is never touched by updates. */
var VERSION = 'v1';
var STATIC_CACHE = 'pixel-studio-static-' + VERSION;
var FONT_CACHE = 'pixel-studio-fonts-' + VERSION;
var APP_SHELL = [
  './',
  'index.html',
  'css/style.css',
  'js/app.js',
  'js/db.js',
  'js/imaging.js',
  'js/pixel.js',
  'js/export.js',
  'js/zip.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(STATIC_CACHE).then(function (cache) { return cache.addAll(APP_SHELL); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== STATIC_CACHE && k !== FONT_CACHE) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (e) {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(
      caches.open(FONT_CACHE).then(function (cache) {
        return cache.match(e.request).then(function (hit) {
          var fetchPromise = fetch(e.request).then(function (res) {
            if (res && (res.status === 200 || res.type === 'opaque')) cache.put(e.request, res.clone());
            return res;
          }).catch(function () { return hit; });
          return hit || fetchPromise;
        });
      })
    );
    return;
  }
  if (url.origin === location.origin) {
    e.respondWith(
      caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
        return hit || fetch(e.request);
      })
    );
  }
});
