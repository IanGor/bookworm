const prefix = 'bookworm-' + self.registration.scope + '-';
const key = prefix + 'e652aae411048a3b';
const cacheFiles = [
  './', './index.html', './style.css', './app.js', './db.js', './worker.js', './library.js',
  './update.html', './update.js',
  './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './engine/bookworm_web.js', './engine/bookworm_web_bg.wasm',
  './licenses/BookwormEngine', './licenses/NOTICE',
  './licenses/OFL-ptserif.txt', './licenses/OFL-liberation.txt', './licenses/OFL-charissil.txt', './licenses/OFL-literata.txt',
];

const upgradePage = new URL('./update.html', self.registration.scope);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const priorKeys = (await caches.keys()).filter(name => name.startsWith(prefix) && name !== key);
    const cache = await caches.open(key);
    await cache.addAll(cacheFiles.map(path => new Request(new URL(path, self.registration.scope), {
      cache: 'reload',
    })));
    // Versions predating the update prompt cannot activate a waiting worker themselves.
    if (priorKeys.length) {
      const prior = await Promise.all(priorKeys.map(async name => (await caches.open(name)).match(upgradePage)));
      if (prior.every(response => !response)) await self.skipWaiting();
    }
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'bookworm-activate') event.waitUntil(self.skipWaiting());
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
    const cached = await cache.match(event.request, { ignoreSearch: true });
    if (event.request.mode === 'navigate' && new URL(event.request.url).pathname === upgradePage.pathname) {
      try { return await fetch(event.request, { cache: 'reload' }); }
      catch { if (cached) return cached; }
    }
    return cached ?? fetch(event.request);
  })());
});
