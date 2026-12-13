/**
 * Load OpenCV.js (Android + iOS).
 *
 * Vendor build uses a separate opencv_js.wasm (faster than embedded base64).
 * Never `await window.cv` — Module.then is a broken thenable on this build.
 */

export const OPENCV_LOCAL = new URL("../vendor/opencv.js", import.meta.url).href;
export const OPENCV_WASM = new URL("../vendor/opencv_js.wasm", import.meta.url).href;
export const OPENCV_CDN =
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";

const CACHE_NAME = "obstacle-flow-opencv-vendor-v3";

const REQUIRED_FNS = [
  "Mat",
  "matFromImageData",
  "cvtColor",
  "goodFeaturesToTrack",
  "calcOpticalFlowPyrLK",
  "findHomography",
  "Size",
  "TermCriteria",
];

export function patchCvConstants(cv) {
  if (!cv) return cv;
  if (cv.TERM_CRITERIA_COUNT == null) cv.TERM_CRITERIA_COUNT = 1;
  if (cv.TERM_CRITERIA_ITER == null) cv.TERM_CRITERIA_ITER = 1;
  if (cv.TERM_CRITERIA_EPS == null) cv.TERM_CRITERIA_EPS = 2;
  if (cv.COLOR_RGBA2GRAY == null && cv.COLOR_RGB2GRAY != null) {
    cv.COLOR_RGBA2GRAY = cv.COLOR_RGB2GRAY;
  }
  if (cv.COLOR_RGBA2GRAY == null) cv.COLOR_RGBA2GRAY = 11;
  try {
    if (typeof cv.then === "function") delete cv.then;
  } catch {
    // ignore
  }
  return cv;
}

export function termCriteriaType(cv) {
  patchCvConstants(cv);
  return cv.TERM_CRITERIA_COUNT | cv.TERM_CRITERIA_EPS;
}

let loadPromise = null;

export function loadOpenCv(onStatus) {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    if (isCvReady(window.cv)) {
      const cv = patchCvConstants(window.cv);
      assertFns(cv);
      return { cv, fromCache: true, source: "memory" };
    }

    // Absolute WASM URL — works even when document.currentScript is null (some WebViews).
    self.__OPENCV_WASM_URL = OPENCV_WASM;

    onStatus?.("טוען OpenCV (JS + WASM)…");
    await yieldToUi();

    const t0 = performance.now();
    // Warm HTTP/SW cache for wasm before script instantiate (Android + iOS).
    onStatus?.("מוריד WASM…");
    await prefetch(OPENCV_WASM).catch(() => {});

    let cv;
    try {
      cv = await injectAndWait(OPENCV_LOCAL, onStatus, { useWasmUrl: true });
    } catch (e) {
      onStatus?.(`מקומי נכשל (${e.message}) — CDN…`);
      delete self.__OPENCV_WASM_URL;
      cv = await injectAndWait(OPENCV_CDN, onStatus, { useWasmUrl: false });
    }

    cv = patchCvConstants(cv);
    window.cv = cv;
    assertFns(cv);
    const sec = ((performance.now() - t0) / 1000).toFixed(1);
    onStatus?.(`OpenCV מוכן אחרי ${sec} שנ׳`);
    void warmCache([OPENCV_LOCAL, OPENCV_WASM]);
    return { cv, fromCache: false, source: "script", seconds: Number(sec) };
  })();
  return loadPromise;
}

function isCvReady(cv) {
  return Boolean(cv && typeof cv.Mat === "function");
}

function assertFns(cv) {
  const missing = REQUIRED_FNS.filter(
    (name) => typeof cv[name] !== "function" && typeof cv[name] !== "object"
  );
  if (missing.length) {
    throw new Error(`OpenCV חסר פונקציות: ${missing.join(", ")}`);
  }
}

async function prefetch(url) {
  const res = await fetch(url, { cache: "force-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // Touch body so the response is fully cached.
  await res.arrayBuffer();
}

async function warmCache(urls) {
  if (!("caches" in window)) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(
      urls.map(async (url) => {
        if (await cache.match(url)) return;
        const res = await fetch(url, { cache: "force-cache" });
        if (res.ok) await cache.put(url, res.clone());
      })
    );
  } catch {
    // ignore
  }
}

function yieldToUi() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setTimeout(resolve, 40));
    });
  });
}

function waitForMat(timeoutMs, onStatus) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    let settled = false;
    let lastSpeak = 0;

    const finish = (cv) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      resolve(cv);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      reject(err);
    };

    const hookRuntime = (cv) => {
      if (!cv || typeof cv !== "object") return;
      try {
        const prev = cv.onRuntimeInitialized;
        cv.onRuntimeInitialized = function onReady() {
          try {
            prev?.call?.(cv);
          } catch {
            // ignore
          }
          if (isCvReady(cv)) finish(cv);
          else if (isCvReady(window.cv)) finish(window.cv);
        };
      } catch {
        // ignore
      }
    };

    if (isCvReady(window.cv)) {
      finish(window.cv);
      return;
    }
    hookRuntime(window.cv);

    const poll = setInterval(() => {
      const cv = window.cv;
      if (isCvReady(cv)) {
        finish(cv);
        return;
      }
      if (cv && typeof cv === "object") hookRuntime(cv);

      const sec = Math.round((Date.now() - t0) / 1000);
      if (sec > 0 && sec % 2 === 0) {
        const detail = !cv
          ? "אין window.cv"
          : typeof cv.Mat === "function"
            ? "Mat מוכן"
            : `cv=${typeof cv}, run=${cv.calledRun ? "yes" : "no"}`;
        onStatus?.(`מאתחל WASM… ${sec} שנ׳ (${detail})`);
      }
      // Reminder every 30s — Android and iOS can both take a while on first compile.
      if (sec >= 30 && sec - lastSpeak >= 30) {
        lastSpeak = sec;
        onStatus?.(`עדיין מאתחל WASM… ${sec} שנ׳ — להשאיר את הלשונית פתוחה`);
      }
    }, 100);

    const timer = setTimeout(() => {
      const cv = window.cv;
      fail(
        new Error(
          `פסק זמן OpenCV אחרי ${Math.round(timeoutMs / 1000)} שנ׳ (cv=${typeof cv}, Mat=${typeof cv?.Mat}). נסה שוב או אלגוריתם צבע רצפה.`
        )
      );
    }, timeoutMs);
  });
}

function injectAndWait(scriptUrl, onStatus, { useWasmUrl }) {
  return new Promise((resolve, reject) => {
    if (isCvReady(window.cv)) {
      resolve(window.cv);
      return;
    }
    if (document.querySelector(`script[data-opencv-src="${scriptUrl}"]`)) {
      waitForMat(180000, onStatus).then(resolve).catch(reject);
      return;
    }

    if (useWasmUrl) self.__OPENCV_WASM_URL = OPENCV_WASM;
    onStatus?.("מריץ opencv.js…");
    const s = document.createElement("script");
    // Non-async so document.currentScript is reliable during eval on more WebViews.
    s.async = false;
    s.src = scriptUrl;
    s.dataset.opencvSrc = scriptUrl;
    s.onload = () => {
      onStatus?.("JS נטען — ממתין ל־WASM (Android/iOS)…");
      waitForMat(180000, onStatus).then(resolve).catch(reject);
    };
    s.onerror = () => reject(new Error("טעינת opencv.js נכשלה"));
    document.head.appendChild(s);
  });
}

export function safeDelete(mat) {
  try {
    mat?.delete?.();
  } catch {
    // ignore
  }
}

export function registerOpenCvServiceWorker() {
  if (!("serviceWorker" in navigator)) return Promise.resolve(false);
  return navigator.serviceWorker
    .register(new URL("../sw.js", import.meta.url), { scope: "./" })
    .then((reg) => {
      reg.update?.();
      return true;
    })
    .catch(() => false);
}
