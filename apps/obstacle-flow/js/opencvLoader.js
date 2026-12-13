/**
 * Load OpenCV.js from a stable same-origin URL (vendor/opencv.js).
 *
 * techstark/opencv builds expose a Module with a broken `.then` that returns
 * itself — `await cv` / `Promise.resolve(cv)` can hang forever even after
 * WASM is ready. Always detect readiness via `cv.Mat` or onRuntimeInitialized.
 */

export const OPENCV_LOCAL = new URL("../vendor/opencv.js", import.meta.url).href;
export const OPENCV_CDN =
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";

const CACHE_NAME = "obstacle-flow-opencv-vendor-v1";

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
  // Prevent accidental await hangs elsewhere.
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

    onStatus?.("טוען קובץ OpenCV…");
    await yieldToUi();

    const t0 = performance.now();
    let cv;
    try {
      cv = await injectAndWait(OPENCV_LOCAL, onStatus);
    } catch (e) {
      onStatus?.(`מקומי נכשל (${e.message}) — CDN…`);
      cv = await injectAndWait(OPENCV_CDN, onStatus);
    }

    cv = patchCvConstants(cv);
    window.cv = cv;
    assertFns(cv);
    const sec = ((performance.now() - t0) / 1000).toFixed(1);
    onStatus?.(`OpenCV מוכן אחרי ${sec} שנ׳`);
    void warmCache(OPENCV_LOCAL);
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

async function warmCache(scriptUrl) {
  if (!("caches" in window)) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    if (await cache.match(scriptUrl)) return;
    const res = await fetch(scriptUrl, { cache: "force-cache" });
    if (res.ok) await cache.put(scriptUrl, res.clone());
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

/**
 * Wait until cv.Mat exists. Never `await cv` — Module.then is unsafe.
 */
function waitForMat(timeoutMs, onStatus) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    let settled = false;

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
      // Factory may assign a thenable Module before Mat appears.
      if (cv && typeof cv === "object") hookRuntime(cv);

      const sec = Math.round((Date.now() - t0) / 1000);
      if (sec > 0 && sec % 2 === 0) {
        onStatus?.(
          cv
            ? `מאתחל OpenCV… ${sec} שנ׳ (מחכה ל־Mat)`
            : `ממתין לסקריפט… ${sec} שנ׳`
        );
      }
    }, 100);

    const timer = setTimeout(() => {
      fail(
        new Error(
          "פסק זמן בטעינת OpenCV. נסה שוב או עבור לאלגוריתם 'צבע רצפה'."
        )
      );
    }, timeoutMs);
  });
}

function injectAndWait(scriptUrl, onStatus) {
  return new Promise((resolve, reject) => {
    // Already injected?
    if (isCvReady(window.cv)) {
      resolve(window.cv);
      return;
    }
    if (document.querySelector(`script[data-opencv-src="${scriptUrl}"]`)) {
      waitForMat(180000, onStatus).then(resolve).catch(reject);
      return;
    }

    onStatus?.("מוריד/מריץ את קובץ OpenCV…");
    const s = document.createElement("script");
    s.async = true;
    s.src = scriptUrl;
    s.dataset.opencvSrc = scriptUrl;
    s.onload = () => {
      onStatus?.("הקובץ רץ — ממתין לאתחול WASM…");
      // Do not await window.cv (broken thenable). Poll Mat instead.
      waitForMat(180000, onStatus).then(resolve).catch(reject);
    };
    s.onerror = () => reject(new Error("טעינת קובץ OpenCV נכשלה"));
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
