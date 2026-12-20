// Shell is cache-first, data is network-first so news stays fresh but still opens offline.
var SHELL = 'shell-v13';
var FILES = ['./', 'index.html', 'style.css', 'app.js', 'stocks.html', 'stocks.js', 'stocks.css', 'gem.js', 'jobs.html', 'jobs.js', 'jobs.css', 'manifest.webmanifest', 'icon.svg'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) { return c.addAll(FILES); }));
  self.skipWaiting();
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== SHELL && k !== 'data'; }).map(function (k) { return caches.delete(k); }));
  }));
  self.clients.claim();
});
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // network-first for everything so updates show immediately, cache only as offline fallback
  e.respondWith(fetch(e.request).then(function (r) {
    var copy = r.clone();
    caches.open(url.pathname.indexOf('/data/') !== -1 ? 'data' : SHELL).then(function (c) { c.put(e.request, copy); });
    return r;
  }).catch(function () { return caches.match(e.request); }));
});
