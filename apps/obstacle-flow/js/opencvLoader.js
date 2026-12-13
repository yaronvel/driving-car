/**
 * Load OpenCV.js with a *stable* script URL so the browser can reuse its
 * compiled-WASM cache across visits.
 *
 * Important: do NOT inject via blob: URLs — each blob URL is unique and forces
 * iPhone/WebKit to recompile WASM every time (~10–40s freeze).
 *
 * We host a copy at ./vendor/opencv.js (same origin as the app). The file is
 * still ~10MB JS that embeds WASM; we cannot ship "already compiled" machine
 * code from the web, but a stable same-origin URL is what enables WebKit's
 * internal bytecode cache after the first successful compile.
 */

/** Prefer same-origin vendor copy (GitHub Pages). */
export const OPENCV_LOCAL = new URL("../vendor/opencv.js", import.meta.url).href;

/** CDN fallback if vendor is missing. */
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

/**
 * @returns {Promise<{ cv: object, fromCache: boolean, source: string }>}
 */
export function loadOpenCv(onStatus) {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    if (window.cv && window.cv.Mat) {
      const cv = patchCvConstants(window.cv);
      assertFns(cv);
      return { cv, fromCache: true, source: "memory" };
    }

    onStatus?.("מכין OpenCV (כתובת יציבה למטמון קימפול)…");
    const { scriptUrl, fromCache, source } = await resolveStableScriptUrl(onStatus);

    onStatus?.(
      fromCache
        ? "מריץ OpenCV — אחרי הקימפול הראשון אמור להיות מהיר יותר…"
        : "קימפול ראשון של OpenCV (10–40 שנ׳ באייפון) — נשמר במטמון הדפדפן…"
    );
    await yieldToUi();
    const raw = await injectAndWait(scriptUrl);
    const cv = patchCvConstants(raw);
    window.cv = cv;
    assertFns(cv);
    // Warm HTTP/SW cache in background (does not change script URL).
    void warmCache(scriptUrl);
    return { cv, fromCache, source };
  })();
  return loadPromise;
}

function assertFns(cv) {
  const missing = REQUIRED_FNS.filter(
    (name) => typeof cv[name] !== "function" && typeof cv[name] !== "object"
  );
  if (missing.length) {
    throw new Error(`OpenCV חסר פונקציות: ${missing.join(", ")}`);
  }
}

/**
 * Always return a stable http(s) URL — never a blob: URL.
 */
async function resolveStableScriptUrl(onStatus) {
  // Same-origin vendor URL is always preferred (even before we probe) —
  // script.onerror will fall back to CDN in injectAndWait.
  onStatus?.("OpenCV מקומי (יציב לקימפול)…");
  return { scriptUrl: OPENCV_LOCAL, fromCache: true, source: "local" };
}

async function warmCache(scriptUrl) {
  if (!("caches" in window)) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    if (await cache.match(scriptUrl)) return;
    const res = await fetch(scriptUrl, { mode: "cors", credentials: "omit", cache: "force-cache" });
    if (res.ok) await cache.put(scriptUrl, res.clone());
  } catch {
    // ignore
  }
}

function yieldToUi() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setTimeout(resolve, 50));
    });
  });
}

function injectAndWait(scriptUrl, allowCdnFallback = true) {
  return new Promise((resolve, reject) => {
    const prev = window.Module;
    let settled = false;
    let poll;
    let timer;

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
    // Stable URL is critical for compile caching.
    s.src = scriptUrl;
    s.onerror = () => {
      if (allowCdnFallback && scriptUrl !== OPENCV_CDN) {
        clearInterval(poll);
        clearTimeout(timer);
        settled = false;
        injectAndWait(OPENCV_CDN, false).then(resolve).catch(reject);
        return;
      }
      fail(new Error("טעינת OpenCV.js נכשלה"));
    };
    document.head.appendChild(s);

    poll = setInterval(() => {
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

    timer = setTimeout(() => {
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
      reg.update?.();
      return true;
    })
    .catch(() => false);
}
