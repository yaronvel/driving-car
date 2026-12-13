/**
 * Load OpenCV.js with a stable same-origin URL (vendor/opencv.js).
 *
 * During WASM compile the main thread is frozen — no UI updates can appear
 * until compile finishes. Callers should warn the user about that.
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

    onStatus?.(
      "מתחיל טעינה — אחרי זה המסך יוקפא בלי הודעות חדשות עד סוף הקימפול"
    );
    await yieldToUi();

    const scriptUrl = OPENCV_LOCAL;
    onStatus?.("טוען קובץ OpenCV מקומי…");
    await yieldToUi();

    const t0 = performance.now();
    let raw;
    try {
      raw = await injectAndWait(scriptUrl);
    } catch (e) {
      onStatus?.("גיבוי CDN…");
      raw = await injectAndWait(OPENCV_CDN, false);
    }

    const cv = patchCvConstants(await waitUntilReady(raw));
    window.cv = cv;
    assertFns(cv);
    const sec = ((performance.now() - t0) / 1000).toFixed(1);
    onStatus?.(`OpenCV מוכן אחרי ${sec} שנ׳`);
    void warmCache(scriptUrl);
    return { cv, fromCache: false, source: "local", seconds: Number(sec) };
  })();
  return loadPromise;
}

function isCvReady(cv) {
  return Boolean(cv && typeof cv.Mat === "function");
}

async function waitUntilReady(cvCandidate) {
  let cv = cvCandidate;
  if (cv && typeof cv.then === "function") {
    cv = await cv;
  }
  // Some builds resolve before Mat is attached — poll briefly.
  const t0 = performance.now();
  while (!isCvReady(cv) && performance.now() - t0 < 15000) {
    if (isCvReady(window.cv)) {
      cv = window.cv;
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!isCvReady(cv) && isCvReady(window.cv)) cv = window.cv;
  if (!isCvReady(cv)) {
    throw new Error("OpenCV נטען אבל Mat לא מוכן");
  }
  return cv;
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
      requestAnimationFrame(() => setTimeout(resolve, 80));
    });
  });
}

function injectAndWait(scriptUrl, allowCdnFallback = true) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let poll;
    let timer;
    let heartbeat;

    const done = (cv) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearInterval(heartbeat);
      clearTimeout(timer);
      resolve(cv);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearInterval(heartbeat);
      clearTimeout(timer);
      reject(err);
    };

    // Keep a wall-clock mark; during freeze timers don't fire until unblocked.
    const started = Date.now();
    heartbeat = setInterval(() => {
      // Only runs when main thread is not frozen.
      const sec = Math.round((Date.now() - started) / 1000);
      console.debug(`[opencv] waiting… ${sec}s cv=`, window.cv);
    }, 2000);

    const s = document.createElement("script");
    s.async = true;
    s.src = scriptUrl;
    s.onload = () => {
      // Script evaluated. cv may be a Promise (techstark) or ready object.
      void settleFromGlobal().then(done).catch(() => {
        // keep polling
      });
    };
    s.onerror = () => {
      if (allowCdnFallback && scriptUrl !== OPENCV_CDN) {
        clearInterval(poll);
        clearInterval(heartbeat);
        clearTimeout(timer);
        settled = false;
        injectAndWait(OPENCV_CDN, false).then(resolve).catch(reject);
        return;
      }
      fail(new Error("טעינת קובץ OpenCV נכשלה"));
    };
    document.head.appendChild(s);

    async function settleFromGlobal() {
      let cv = window.cv;
      if (!cv) throw new Error("no cv yet");
      if (typeof cv.then === "function") {
        cv = await cv;
        window.cv = cv;
      }
      if (typeof cv === "function") {
        // Emscripten factory style
        cv = await cv();
        window.cv = cv;
      }
      return waitUntilReady(cv);
    }

    poll = setInterval(() => {
      void settleFromGlobal()
        .then(done)
        .catch(() => {});
    }, 200);

    // Fires only after main thread unfreezes; allow long first compile on iPhone X.
    timer = setTimeout(() => {
      fail(
        new Error(
          "פסק זמן אחרי ~3 דקות. נסה שוב, או עבור לאלגוריתם 'צבע רצפה'. אם Bluefy הורג את הלשונית — אין מספיק זיכרון."
        )
      );
    }, 180000);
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
