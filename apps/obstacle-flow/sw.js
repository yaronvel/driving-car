/* Cache-first for same-origin OpenCV JS + WASM (Android + iOS). */
const CACHE = "obstacle-flow-shell-v3";
const OPENCV_CDN =
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const base = self.registration.scope;
      for (const rel of ["vendor/opencv.js", "vendor/opencv_js.wasm"]) {
        try {
          const url = new URL(rel, base).href;
          const res = await fetch(url);
          if (res.ok) await cache.put(url, res.clone());
        } catch {
          // ignore
        }
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith("obstacle-flow-shell-") && k !== CACHE)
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
    url.includes("opencv_js.wasm") ||
    url.includes("opencv.js") ||
    url.includes("@techstark/opencv-js");
  if (!isOpenCv) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(event.request);
      if (hit) return hit;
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
