const build = {"revision":"736a3ee31385292a54d0","files":["assets/browser-Cco8u9hw.js","assets/index-DU6qAFG7.js","assets/index-xrDYdZ6P.css","assets/lamejs-BXjdIOCo.js","favicon.svg","icons/apple-touch-icon.png","icons/icon-192.png","icons/icon-512.png","icons/icon-maskable-512.png","index.html","manifest.webmanifest","third-party.txt"]};
const scope = self.registration.scope;
const cachePrefix = `airchord:${scope}:`;
const cacheName = `${cachePrefix}${build.revision}`;
const appShell = new URL('index.html', scope).href;
const appPaths = new Set([new URL(scope).pathname, new URL(appShell).pathname]);
const assets = new Set(build.files.map(file => new URL(file, scope).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const requests = Array.from(assets, url => new Request(url, { cache: 'reload' }));
    await cache.addAll(requests);
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const outdated = keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName);
    await Promise.all(outdated.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const isAppNavigation = request.mode === 'navigate' && appPaths.has(new URL(request.url).pathname);
  const url = isAppNavigation ? appShell : request.url;
  if (!assets.has(url)) return;

  event.respondWith((async () => {
    const cached = await caches.match(url, { cacheName });
    return cached ?? fetch(request);
  })());
});
