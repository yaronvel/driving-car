/* Cache-first for same-origin OpenCV vendor + CDN fallback URL. */
const CACHE = "obstacle-flow-shell-v2";
const OPENCV_CDN =
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // Prefetch same-origin vendor if present.
      try {
        const local = new URL("vendor/opencv.js", self.registration.scope).href;
        const res = await fetch(local);
        if (res.ok) await cache.put(local, res.clone());
      } catch {
        // ignore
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
  const isOpenCv =
    url.includes("/vendor/opencv.js") ||
    url.includes("opencv.js") ||
    url.includes("@techstark/opencv-js");
  if (!isOpenCv) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(event.request);
      if (hit) return hit;
      // Also try matching without query string
      const hit2 = await cache.match(url.split("?")[0]);
      if (hit2) return hit2;
      const res = await fetch(event.request);
      if (res.ok) {
        await cache.put(event.request, res.clone());
        if (url.includes(OPENCV_CDN)) await cache.put(OPENCV_CDN, res.clone());
      }
      return res;
    })()
  );
});
