/**
 * Load single-thread OpenCV.js WASM, cached after the first download.
 */

export const OPENCV_URL =
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";

const CACHE_NAME = "obstacle-flow-opencv-v4.10.0";

/** Only functions that must exist. Constants are patched separately. */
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

/**
 * OpenCV values: COUNT/ITER=1, EPS=2. Many JS builds omit the named exports.
 */
export function patchCvConstants(cv) {
  if (!cv) return cv;
  if (cv.TERM_CRITERIA_COUNT == null) cv.TERM_CRITERIA_COUNT = 1;
  if (cv.TERM_CRITERIA_ITER == null) cv.TERM_CRITERIA_ITER = 1;
  if (cv.TERM_CRITERIA_EPS == null) cv.TERM_CRITERIA_EPS = 2;
  if (cv.COLOR_RGBA2GRAY == null && cv.COLOR_RGB2GRAY != null) {
    cv.COLOR_RGBA2GRAY = cv.COLOR_RGB2GRAY;
  }
  // Common RGBA→GRAY code in OpenCV is 11
  if (cv.COLOR_RGBA2GRAY == null) cv.COLOR_RGBA2GRAY = 11;
  return cv;
}

export function termCriteriaType(cv) {
  patchCvConstants(cv);
  return cv.TERM_CRITERIA_COUNT | cv.TERM_CRITERIA_EPS;
}

let loadPromise = null;

/**
 * @returns {Promise<{ cv: object, fromCache: boolean, bytes?: number }>}
 */
export function loadOpenCv(onStatus) {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    if (window.cv && window.cv.Mat) {
      const cv = patchCvConstants(window.cv);
      assertFns(cv);
      return { cv, fromCache: true };
    }

    onStatus?.("בודק מטמון OpenCV…");
    const { scriptUrl, fromCache, bytes } = await resolveScriptUrl(onStatus);
    // Download finishes here. WASM *compile* on the main thread is what freezes iPhone.
    onStatus?.(
      fromCache
        ? "מקמפל OpenCV מהמטמון (עלול להיתקע 10–40 שנ׳)…"
        : "מקמפל OpenCV אחרי הורדה (עלול להיתקע 10–40 שנ׳)…"
    );
    await yieldToUi();
    const raw = await injectAndWait(scriptUrl);
    const cv = patchCvConstants(raw);
    window.cv = cv;
    assertFns(cv);
    return { cv, fromCache, bytes };
  })();
  return loadPromise;
}

function assertFns(cv) {
  const missing = REQUIRED_FNS.filter(
    (name) => typeof cv[name] !== "function" && typeof cv[name] !== "object"
  );
  // Mat/Size are classes (functions). COLOR etc. are numbers — not in REQUIRED_FNS.
  if (missing.length) {
    throw new Error(`OpenCV חסר פונקציות: ${missing.join(", ")}`);
  }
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
  await cache.put(OPENCV_URL, res.clone());
  const blob = await res.blob();
  return {
    scriptUrl: URL.createObjectURL(blob),
    fromCache: false,
    bytes: blob.size,
  };
}

/** Let the browser paint the “compiling” UI before WASM blocks the main thread. */
function yieldToUi() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setTimeout(resolve, 50);
      });
    });
  });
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
      // Force activate updated worker so old cached app JS is not sticky.
      reg.update?.();
      return true;
    })
    .catch(() => false);
}
