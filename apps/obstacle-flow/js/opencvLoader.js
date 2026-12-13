/**
 * Load single-thread OpenCV.js WASM, cached after the first download.
 *
 * Uses a versioned jsDelivr URL (CORS + long HTTP cache) and the Cache API so
 * Bluefy/Safari can serve OpenCV from disk on later visits.
 */

// Versioned + CORS + immutable — better than docs.opencv.org/4.x (no stable cache).
export const OPENCV_URL =
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";

const CACHE_NAME = "obstacle-flow-opencv-v4.10.0";

const REQUIRED = [
  "Mat",
  "matFromImageData",
  "cvtColor",
  "goodFeaturesToTrack",
  "calcOpticalFlowPyrLK",
  "findHomography",
  "Size",
  "TermCriteria",
  "COLOR_RGBA2GRAY",
];

/**
 * Some OpenCV.js builds omit TERM_CRITERIA_* exports.
 * OpenCV values: COUNT/ITER=1, EPS=2.
 */
export function termCriteriaType(cv) {
  const count =
    cv.TERM_CRITERIA_COUNT ??
    cv.TERM_CRITERIA_ITER ??
    cv.CV_TERMCRIT_ITER ??
    1;
  const eps = cv.TERM_CRITERIA_EPS ?? cv.CV_TERMCRIT_EPS ?? 2;
  return count | eps;
}

let loadPromise = null;

/**
 * @returns {Promise<{ cv: object, fromCache: boolean, bytes?: number }>}
 */
export function loadOpenCv(onStatus) {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    if (window.cv && window.cv.Mat) {
      const missing = verifyApis(window.cv);
      if (missing.length) {
        throw new Error(`OpenCV חסר פונקציות: ${missing.join(", ")}`);
      }
      return { cv: window.cv, fromCache: true };
    }

    onStatus?.("בודק מטמון OpenCV…");
    const { scriptUrl, fromCache, bytes } = await resolveScriptUrl(onStatus);
    onStatus?.(fromCache ? "טוען OpenCV מהמטמון…" : "מריץ OpenCV…");

    const cv = await injectAndWait(scriptUrl);
    const missing = verifyApis(cv);
    if (missing.length) {
      throw new Error(`OpenCV חסר פונקציות: ${missing.join(", ")}`);
    }
    return { cv, fromCache, bytes };
  })();
  return loadPromise;
}

async function resolveScriptUrl(onStatus) {
  if (!("caches" in window)) {
    onStatus?.("מוריד OpenCV (אין Cache API)…");
    return { scriptUrl: OPENCV_URL, fromCache: false };
  }

  const cache = await caches.open(CACHE_NAME);
  let res = await cache.match(OPENCV_URL);
  if (res) {
    const blob = await res.blob();
    return {
      scriptUrl: URL.createObjectURL(blob),
      fromCache: true,
      bytes: blob.size,
    };
  }

  onStatus?.("מוריד OpenCV פעם אחת (~10MB)…");
  res = await fetch(OPENCV_URL, { mode: "cors", credentials: "omit" });
  if (!res.ok) {
    throw new Error(`הורדת OpenCV נכשלה (${res.status})`);
  }
  // Store a clone before consuming.
  await cache.put(OPENCV_URL, res.clone());
  const blob = await res.blob();
  return {
    scriptUrl: URL.createObjectURL(blob),
    fromCache: false,
    bytes: blob.size,
  };
}

function injectAndWait(scriptUrl) {
  return new Promise((resolve, reject) => {
    const prev = window.Module;
    let settled = false;
    const done = (cv) => {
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

    window.Module = {
      ...(prev || {}),
      onRuntimeInitialized() {
        try {
          prev?.onRuntimeInitialized?.();
        } catch {
          // ignore
        }
        if (window.cv && window.cv.Mat) done(window.cv);
      },
    };

    const s = document.createElement("script");
    s.async = true;
    s.src = scriptUrl;
    s.onerror = () => fail(new Error("טעינת OpenCV.js נכשלה"));
    document.head.appendChild(s);

    const poll = setInterval(() => {
      if (window.cv && typeof window.cv.then === "function") {
        clearInterval(poll);
        window.cv
          .then((cv) => {
            window.cv = cv;
            done(cv);
          })
          .catch(fail);
      } else if (window.cv && window.cv.Mat) {
        done(window.cv);
      }
    }, 50);

    const timer = setTimeout(() => {
      fail(new Error("פסק זמן בטעינת OpenCV.js"));
    }, 120000);
  });
}

function verifyApis(cv) {
  if (!cv) return REQUIRED.slice();
  return REQUIRED.filter((name) => typeof cv[name] === "undefined");
}

export function safeDelete(mat) {
  try {
    mat?.delete?.();
  } catch {
    // ignore
  }
}

/** Register a tiny SW so opencv survives across sessions even better. */
export function registerOpenCvServiceWorker() {
  if (!("serviceWorker" in navigator)) return Promise.resolve(false);
  return navigator.serviceWorker
    .register(new URL("../sw.js", import.meta.url), { scope: "./" })
    .then(() => true)
    .catch(() => false);
}
