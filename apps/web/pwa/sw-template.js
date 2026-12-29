/**
 * Pi-Mobile production service worker template.
 *
 * The Web build replaces `PWA_BUILD` below with a content-derived cache
 * version and the sorted allowlist of static shell files emitted into
 * `apps/web/dist`. Only those exact same-origin GET URLs are ever served from
 * Cache Storage. Every other request — API, authorization, uploads, generated
 * exports, transcripts, provider traffic, cross-origin requests and all
 * non-GET methods — is not intercepted at all, so the browser handles it and
 * nothing enters a cache.
 *
 * The worker opens no provider connection itself: it contains no direct
 * network call, no background sync, periodic sync, push, notification,
 * telemetry or third-party import. Product data lives in IndexedDB and is
 * never read, changed or cleared here. Updates wait until the page asks for
 * activation after streams settle.
 */
const PWA_BUILD = JSON.parse('__PI_MOBILE_PWA_BUILD__');
const CACHE_PREFIX = 'pi-mobile-static-';
const CACHE_NAME = `${CACHE_PREFIX}${PWA_BUILD.version}`;
const PRECACHE_URLS = Object.freeze(PWA_BUILD.precache);
const PRECACHE_PATHS = new Set(PRECACHE_URLS);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' }))),
      )
      .then(() => {
        // An update stays waiting until the page offers it and sends
        // SKIP_WAITING after in-flight streams settle.
      }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (typeof data === 'object' && data !== null && data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function sameOriginPath(request) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  if (url.origin !== self.location.origin) {
    return null;
  }
  return url.pathname;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') {
    return;
  }
  const path = sameOriginPath(request);
  if (path === null) {
    return;
  }

  if (request.mode === 'navigate') {
    if (path !== '/' && path !== '/index.html') {
      return;
    }
    event.respondWith(
      caches
        .open(CACHE_NAME)
        .then((cache) => cache.match('/index.html'))
        .then((cached) => {
          if (cached !== undefined) {
            return cached;
          }
          return new Response('Offline shell unavailable', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }),
    );
    return;
  }

  if (!PRECACHE_PATHS.has(path)) {
    return;
  }
  event.respondWith(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.match(path))
      .then((cached) => {
        if (cached !== undefined) {
          return cached;
        }
        return new Response('', { status: 504, statusText: 'Gateway Timeout' });
      }),
  );
});
