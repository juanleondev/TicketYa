/*
 * TicketYa service worker (hand-written, no build step). Lets the POS open
 * without network after the first visit:
 * - navigations: network first, falling back to the cached page (and to the
 *   cached /pos shell for any /pos route) on network errors, 5xx responses or
 *   a timeout when a cached copy exists;
 * - POS pages are cached together with the /_next/static files their HTML
 *   references, so a page never visited online (e.g. /pos/history) still
 *   hydrates offline;
 * - /_next/static/*: cache first (file names are content-hashed);
 * - /api/*: never cached (data lives in IndexedDB; the sync engine handles offline).
 * Registered only in production builds (components/pos/service-worker.tsx).
 */
const VERSION = "v1";
const PAGES_CACHE = `ticketya-pages-${VERSION}`;
const STATIC_CACHE = `ticketya-static-${VERSION}`;
const CURRENT_CACHES = [PAGES_CACHE, STATIC_CACHE];

const PRECACHE_PAGES = ["/pos", "/pos/history", "/pos/cash"];
const PRECACHE_ASSETS = ["/manifest.webmanifest", "/icon.svg"];
const NETWORK_TIMEOUT_MS = 4000;

// Only POS pages are kept offline; admin pages need the API anyway.
const isCacheablePage = (url) => url.pathname === "/" || url.pathname === "/pos" || url.pathname.startsWith("/pos/");
const isStatic = (url) => url.pathname.startsWith("/_next/static/");
const isPublicAsset = (url) => PRECACHE_ASSETS.includes(url.pathname);

// Static files referenced by a page: <script>/<link> tags and the chunk lists of the RSC payload.
const STATIC_REF = /(?:\/_next\/)?static\/(?:chunks|css|media)\/[^"'\s\\)]+/g;

/** Caches a POS page and every static file its HTML references. */
async function cachePageWithAssets(path) {
  const response = await fetch(path, { credentials: "same-origin" });
  if (!response.ok || response.type !== "basic") return;
  const html = await response.clone().text();
  const pages = await caches.open(PAGES_CACHE);
  await pages.put(path, response);
  const assets = await caches.open(STATIC_CACHE);
  const urls = new Set((html.match(STATIC_REF) || []).map((ref) => (ref.startsWith("/") ? ref : `/_next/${ref}`)));
  await Promise.allSettled(
    [...urls].map(async (href) => {
      if (!(await assets.match(href))) await assets.add(href);
    }),
  );
}

/** Refreshes every precached page; failures (e.g. offline) keep the previous copies. */
function precachePages() {
  return Promise.allSettled(PRECACHE_PAGES.map(cachePageWithAssets));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      // A failed precache (e.g. offline install) must not block the worker.
      await precachePages();
      const assets = await caches.open(STATIC_CACHE);
      await Promise.allSettled(PRECACHE_ASSETS.map((path) => assets.add(path)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith("ticketya-") && !CURRENT_CACHES.includes(name))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

// The page sends the static files it loaded before this worker controlled it.
// It is sent on every POS load, so the precached pages (and their chunks) are
// also refreshed after each deploy, not only when the worker is installed.
self.addEventListener("message", (event) => {
  const data = event.data;
  if (data?.type !== "CACHE_URLS" || !Array.isArray(data.urls)) return;
  event.waitUntil(
    (async () => {
      await precachePages();
      const pages = await caches.open(PAGES_CACHE);
      const assets = await caches.open(STATIC_CACHE);
      await Promise.allSettled(
        data.urls.map(async (href) => {
          const url = new URL(href, self.location.origin);
          if (url.origin !== self.location.origin) return;
          if (isStatic(url)) {
            if (!(await assets.match(url.href))) await assets.add(url.href);
          } else if (isCacheablePage(url)) {
            await pages.add(url.pathname);
          }
        }),
      );
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(navigate(request, url));
  } else if (isStatic(url)) {
    event.respondWith(cacheFirst(request));
  } else if (isPublicAsset(url)) {
    event.respondWith(staleWhileRevalidate(request));
  }
  // Everything else (e.g. RSC payloads) goes to the network as usual; when it
  // fails offline, Next.js falls back to a full navigation served from the cache.
});

async function navigate(request, url) {
  const cache = await caches.open(PAGES_CACHE);
  const cached =
    (await cache.match(request, { ignoreSearch: true, ignoreVary: true })) ||
    (url.pathname.startsWith("/pos") ? await cache.match("/pos", { ignoreVary: true }) : undefined);

  const network = fetch(request).then(async (response) => {
    if (response.ok && response.type === "basic" && isCacheablePage(url)) {
      await cache.put(url.pathname, response.clone());
    }
    return response;
  });

  if (!cached) {
    return network.catch(() => offlinePage());
  }
  // Gateway errors (502/503/522…) are common on flaky venue links: the cached POS beats an error page.
  const networkOrCached = network.then((response) => (response.status >= 500 ? cached : response)).catch(() => cached);
  // Slow or flaky connection: serve the cached page after a short wait.
  const timeout = new Promise((resolve) => setTimeout(() => resolve(cached), NETWORK_TIMEOUT_MS));
  return Promise.race([networkOrCached, timeout]);
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then(async (response) => {
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })
    .catch(() => cached);
  return cached || network;
}

function offlinePage() {
  return new Response(
    '<!doctype html><html lang="es-PE"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sin conexión · TicketYa</title><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:1.5rem"><div><h1>Sin conexión</h1><p>Esta página no está disponible sin internet. Abre la caja en <a href="/pos">/pos</a>.</p></div></body></html>',
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}
