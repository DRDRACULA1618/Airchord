const build = {"revision":"3f17c1c82618a2a39098","files":["assets/browser-Cco8u9hw.js","assets/index-CBA2sr37.css","assets/index-DyuhppUw.js","assets/lamejs-BXjdIOCo.js","favicon.svg","icons/apple-touch-icon.png","icons/icon-192.png","icons/icon-512.png","icons/icon-maskable-512.png","index.html","manifest.webmanifest","third-party.txt"]};
const scope = self.registration.scope;
const cachePrefix = `airchord:${scope}:`;
const cacheName = `${cachePrefix}${build.revision}`;
const legacyName = `${cachePrefix}legacy-assets`;
const appShell = new URL('index.html', scope).href;
const appPaths = new Set([new URL(scope).pathname, new URL(appShell).pathname]);
const assets = new Set(build.files.map(file => new URL(file, scope).href));
const assetDirectory = new URL('assets/', scope).pathname;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const requests = Array.from(assets, url => new Request(url, { cache: 'reload' }));
    await cache.addAll(requests);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const outdated = keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName && key !== legacyName);
    const legacy = await caches.open(legacyName);
    for (const key of outdated) {
      // Open tabs may still need lazily loaded chunks from their previous build.
      try {
        const cache = await caches.open(key);
        for (const request of await cache.keys()) {
          if (!new URL(request.url).pathname.startsWith(assetDirectory)) continue;
          const response = await cache.match(request);
          if (response) await legacy.put(request, response);
        }
        await caches.delete(key);
      } catch {
        // Retain the original cache when the migration cannot complete.
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'AIRCHORD_CHECK_VERSION' || !event.ports?.[0]) return;
  let current = false;
  try {
    current = assets.has(new URL(event.data.script, scope).href);
  } catch {
    // A missing or invalid module URL will prompt a safe refresh.
  }
  event.ports[0].postMessage({ current });
});

async function networkFirst(request, cached) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(request, { cache: 'no-cache', signal: controller.signal });
    if (response.ok) return response;
  } catch {
    // The cached app remains available when the connection fails.
  } finally {
    clearTimeout(timeout);
  }
  return cached ?? fetch(request);
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const parsed = new URL(request.url);
  const isAppNavigation = request.mode === 'navigate' && appPaths.has(parsed.pathname);
  const url = isAppNavigation ? appShell : request.url;
  const isOldAsset = parsed.origin === new URL(scope).origin && parsed.pathname.startsWith(assetDirectory);
  if (!assets.has(url) && !isOldAsset) return;

  event.respondWith((async () => {
    const cached = await caches.match(url, { cacheName }) ??
      (isOldAsset ? await caches.match(url) : undefined);
    if (isAppNavigation) return networkFirst(request, cached);
    return cached ?? fetch(request);
  })());
});
