/* Minental map service worker.
 * Strategy: cache-first for versioned static tiles (immutable by
 * `?v=TILE_V`), network-first for everything else. kvdb.io is
 * NEVER cached — marker sync must always hit the network.
 * On activate, old tile caches are dropped (TILE_V changes per
 * bake make stale entries unreachable anyway). */

const TILE_CACHE = "minental-tiles-v1";
const CORE_CACHE = "minental-core-v1";
const CORE = ["./", "./index.html", "./app.js", "./bounds.json"];

self.addEventListener("install", ev => {
  ev.waitUntil(
    caches.open(CORE_CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", ev => {
  ev.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k =>
        k !== TILE_CACHE && k !== CORE_CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", ev => {
  const url = new URL(ev.request.url);
  // Never touch the marker store or anything non-GET.
  if (ev.request.method !== "GET" || url.hostname === "kvdb.io") return;

  // Versioned tiles: cache-first — they're immutable per TILE_V.
  if (/\.(webp|png|jpg|jpeg)(\?|$)/.test(url.pathname) || url.search.includes("v=")) {
    ev.respondWith(
      caches.open(TILE_CACHE).then(cache =>
        cache.match(ev.request).then(hit => hit ||
          fetch(ev.request).then(res => {
            if (res.ok) cache.put(ev.request, res.clone());
            return res;
          })
        )
      )
    );
    return;
  }

  // App shell + data: network-first, fall back to cache offline.
  ev.respondWith(
    fetch(ev.request).then(res => {
      if (res.ok && (url.origin === location.origin)) {
        const copy = res.clone();
        caches.open(CORE_CACHE).then(c => c.put(ev.request, copy));
      }
      return res;
    }).catch(() =>
      caches.match(ev.request).then(hit => hit || caches.match("./index.html"))
    )
  );
});
