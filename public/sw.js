/* SyncClipboard Web — Service Worker
 * 策略：
 *   - 导航请求：network-first，断网回落缓存的应用外壳
 *   - 静态资源：stale-while-revalidate
 *   - /api、/file、/SyncClipboard.json、/events、config.json：永不缓存
 * 所有路径都相对于 registration scope，所以子路径部署（/clip/）也能正常工作。
 */
const VERSION = 'v1.1.0';
const SHELL_CACHE = `scw-shell-${VERSION}`;
const ASSET_CACHE = `scw-assets-${VERSION}`;
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon.svg', './icon-192.png'];

const SCOPE = new URL(self.registration.scope).pathname;
const NEVER = [
  SCOPE + 'api/',
  SCOPE + 'file/',
  SCOPE + 'events',
  SCOPE + 'SyncClipboard.json',
  SCOPE + 'config.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('scw-') && key !== SHELL_CACHE && key !== ASSET_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER.some((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix))) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(SCOPE + 'index.html', copy));
          return response;
        })
        .catch(async () => (await caches.match(SCOPE + 'index.html')) ?? Response.error()),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(ASSET_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached ?? Response.error());
      return cached ?? network;
    }),
  );
});
