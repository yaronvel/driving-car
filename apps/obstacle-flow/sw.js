/* Service worker: cache-first for OpenCV + app shell. */
const CACHE = "obstacle-flow-shell-v1";
const OPENCV =
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(OPENCV, { mode: "cors", credentials: "omit" });
        if (res.ok) await cache.put(OPENCV, res.clone());
      } catch {
        // First visit offline — ignore; page Cache API may still fill later.
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = event.request.url;
  if (!url.includes("opencv.js") && !url.includes("@techstark/opencv-js")) {
    return;
  }
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(OPENCV);
      if (hit) return hit;
      const res = await fetch(event.request);
      if (res.ok) await cache.put(OPENCV, res.clone());
      return res;
    })()
  );
});
