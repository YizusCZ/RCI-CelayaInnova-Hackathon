// App-shell cache so the capture screen opens without signal; reports go to the localStorage outbox.
const CACHE = "celaya-reporta-v9";
const SHELL = ["/", "/index.html", "/styles.css", "/boot.js", "/app.js", "/exif.js", "/manifest.webmanifest", "/fonts/inter-latin-wght.woff2", "/img/paloma.png", "/img/paloma-vuelo.webp", "/img/icon-192.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.startsWith("/v1/") || url.pathname.startsWith("/e/")) return;
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request).then((r) => r ?? caches.match("/index.html"))));
});
