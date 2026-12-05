/* Log Trace Mobile service worker: cache the shell only. API calls always go
   to the network so project/todo data is never served stale. */
const CACHE = "logtrace-mobile-v2";
const SHELL = ["./index.html", "./manifest.webmanifest", "./icons/icon-128.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.pathname.includes("/companion/")) {
    return;
  }
  // Navigations are network-first so a new desktop build is picked up on the
  // next launch; the cached shell is only the offline fallback.
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(() => caches.match("./index.html")));
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request)),
  );
});
