/* eslint-disable no-undef */
// Amar Hisab offline app shell.
//
// This file is served from the app's base path (GitHub Pages project subpath),
// so every URL below is derived from the service worker's own registration
// scope instead of being hard-coded to the domain root.
//
// The build step (vite.config.js offlineAppShellPrecache) replaces the
// PRECACHE placeholder below with the JSON list of that build's hashed assets,
// so the whole shell is cached at install time - not just index.html.

const CACHE_VERSION = "amar-hisab-shell-v5"; // bump when non-hashed shell files (prepaint.css/theme-init.js) change
// Replaced with a JSON array of this build's assets. When the raw file is
// served (dev server, or a build that skipped the plugin) it stays a literal
// token, JSON.parse throws, and the install handler falls back to the two shell
// URLs below - so the service worker still installs instead of breaking.
const PRECACHE_RAW = "__AH_PRECACHE_MANIFEST__";

let PRECACHE = [];
try {
  const parsed = JSON.parse(PRECACHE_RAW);
  if (Array.isArray(parsed)) PRECACHE = parsed.filter((url) => typeof url === "string");
} catch (error) {
  PRECACHE = [];
}

const SCOPE_URL = new URL(self.registration.scope);
const BASE_PATH = SCOPE_URL.pathname.endsWith("/")
  ? SCOPE_URL.pathname
  : SCOPE_URL.pathname + "/";
const INDEX_URL = BASE_PATH + "index.html";

function toAbsolute(path) {
  try {
    return new URL(path, SCOPE_URL).toString();
  } catch (error) {
    return "";
  }
}

function offlineResponse() {
  return new Response("Offline. The app shell is not cached yet.", {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

async function putInCache(request, response) {
  if (!response || !response.ok) return;
  try {
    const cache = await caches.open(CACHE_VERSION);
    await cache.put(request, response.clone());
  } catch (error) {
    // A failed cache write must never break the live response.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      const urls = PRECACHE.length ? PRECACHE : [BASE_PATH, INDEX_URL];
      await Promise.all(
        urls.map(async (path) => {
          const absolute = toAbsolute(path);
          if (!absolute) return;
          try {
            await cache.add(absolute);
          } catch (error) {
            // One missing asset (e.g. an icon that was not generated) must not
            // block the whole service worker installation.
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("amar-hisab-shell-") && key !== CACHE_VERSION)
          .map((key) => caches.delete(key)),
      );
      // Prune stale hashed assets from the CURRENT cache too: cache-first
      // serving would otherwise keep every past deploy's assets forever.
      // Keep only this build's precache manifest plus the shell documents.
      try {
        const cache = await caches.open(CACHE_VERSION);
        const keep = new Set(
          [...PRECACHE, BASE_PATH, INDEX_URL].map((path) => toAbsolute(path)).filter(Boolean),
        );
        if (keep.size > 2) {
          const requests = await cache.keys();
          await Promise.all(
            requests
              .filter((request) => !keep.has(request.url))
              .map((request) => cache.delete(request)),
          );
        }
      } catch (error) {
        // Pruning is housekeeping; never block activation on it.
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never touch requests outside this app (other GitHub Pages projects).
  if (!url.pathname.startsWith(BASE_PATH)) return;
  // The Apps Script API (and anything that looks like it) is never cached:
  // authentication and financial responses must not be served from disk.
  if (url.pathname.includes("/exec")) return;
  if (request.headers.has("range")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          await putInCache(INDEX_URL, fresh);
          return fresh;
        } catch (error) {
          const cached =
            (await caches.match(INDEX_URL)) ||
            (await caches.match(BASE_PATH)) ||
            (await caches.match(toAbsolute("index.html")));
          return cached || offlineResponse();
        }
      })(),
    );
    return;
  }

  // Non-hashed shell files must never be cache-first: fresh index.html
  // paired with a stale prepaint.css rendered the splash unstyled.
  if (/\/(prepaint\.css|theme-init\.js|manifest\.webmanifest)$/.test(url.pathname)) {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          await putInCache(request, fresh);
          return fresh;
        } catch (error) {
          return (await caches.match(request, { ignoreSearch: true })) || offlineResponse();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      try {
        const fresh = await fetch(request);
        await putInCache(request, fresh);
        return fresh;
      } catch (error) {
        return offlineResponse();
      }
    })(),
  );
});
