/* Cache OpenCV JS + WASM. Bust old caches that could serve a mismatched pair. */
const CACHE = "obstacle-flow-shell-v4";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith("obstacle-flow-") && k !== CACHE)
          .map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const url = event.request.url;
  const isOpenCv =
    url.includes("/vendor/opencv.js") ||
    url.includes("/vendor/opencv_js.wasm") ||
    url.includes("@techstark/opencv-js");
  if (!isOpenCv) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(event.request);
      if (hit) return hit;
      const res = await fetch(event.request);
      if (res.ok) await cache.put(event.request, res.clone());
      return res;
    })()
  );
});
