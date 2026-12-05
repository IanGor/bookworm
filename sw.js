const prefix = 'bookworm-' + self.registration.scope + '-';
const key = prefix + '29ea632313b9a1d8';
const cacheFiles = [
  './', './index.html', './style.css', './app.js', './db.js', './worker.js', './library.js',
  './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './engine/bookworm_web.js', './engine/bookworm_web_bg.wasm',
  './licenses/BookwormEngine', './licenses/NOTICE',
  './licenses/OFL-ptserif.txt', './licenses/OFL-liberation.txt', './licenses/OFL-charissil.txt', './licenses/OFL-literata.txt',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(key).then(cache => cache.addAll(cacheFiles.map(path => new Request(new URL(path, self.registration.scope), { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(name => name.startsWith(prefix) && name !== key)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !cacheFiles.some(path =>
    new URL(path, self.registration.scope).href === event.request.url.split('?')[0])) return;

  event.respondWith((async () => {
    const cache = await caches.open(key);
    return await cache.match(event.request, { ignoreSearch: true }) ?? fetch(event.request);
  })());
});
