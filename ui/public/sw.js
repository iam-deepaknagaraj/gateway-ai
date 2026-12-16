// Only one job: when a page can't be fetched at all, show Gateway's offline screen instead of the browser's.
// Nothing else is cached, so the app is always the version the server has.
const CACHE = "gateway-offline-v1"

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/offline.html", "/favicon.svg"])).then(() => self.skipWaiting()))
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("gateway-offline") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener("fetch", (event) => {
  const req = event.request
  const url = new URL(req.url)
  if (req.method !== "GET" || url.origin !== location.origin) return
  if (req.mode === "navigate") event.respondWith(fetch(req).catch(() => caches.match("/offline.html")))
  else if (url.pathname === "/favicon.svg") event.respondWith(fetch(req).catch(() => caches.match(req)))
})
