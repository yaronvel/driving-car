/**
 * Load OpenCV.js (Android + iOS).
 *
 * Prefetch WASM bytes and pass Module.wasmBinary so WebViews don't depend on
 * locateFile / second fetch (a common hang after "JS loaded").
 * Never `await window.cv` — Module.then is unsafe on this build.
 */

export const OPENCV_LOCAL = new URL("../vendor/opencv.js", import.meta.url).href;
export const OPENCV_WASM = new URL("../vendor/opencv_js.wasm", import.meta.url).href;
export const OPENCV_CDN =
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";

const CACHE_NAME = "obstacle-flow-opencv-vendor-v4";
const LOCAL_WAIT_MS = 60000;
const CDN_WAIT_MS = 120000;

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
    try {
      if (isCvReady(window.cv)) {
        const cv = patchCvConstants(window.cv);
        assertFns(cv);
        return { cv, fromCache: true, source: "memory", seconds: 0 };
      }

      const t0 = performance.now();
      onStatus?.("OpenCV: מתחיל…");

      let cv;
      try {
        cv = await loadLocal(onStatus);
      } catch (e) {
        onStatus?.(`מקומי נכשל: ${e.message}`);
        onStatus?.("מנסה CDN (WASM בתוך הקובץ)…");
        clearInjectedScripts();
        cv = await loadCdn(onStatus);
      }

      cv = patchCvConstants(cv);
      window.cv = cv;
      assertFns(cv);
      const sec = ((performance.now() - t0) / 1000).toFixed(1);
      onStatus?.(`OpenCV מוכן אחרי ${sec} שנ׳`);
      return { cv, fromCache: false, source: "script", seconds: Number(sec) };
    } catch (e) {
      loadPromise = null; // allow retry
      throw e;
    }
  })();
  return loadPromise;
}

async function loadLocal(onStatus) {
  onStatus?.(`OpenCV: מוריד WASM…`);
  const wasmBinary = await fetchWasm(OPENCV_WASM, onStatus);

  self.__OPENCV_WASM_URL = OPENCV_WASM;
  self.__OPENCV_MODULE = {
    wasmBinary,
    locateFile(path) {
      if (/\.wasm$/i.test(path)) return OPENCV_WASM;
      return path;
    },
    onAbort(what) {
      self.__OPENCV_LAST_ABORT = String(what);
      onStatus?.(`OpenCV abort: ${String(what).slice(0, 80)}`);
    },
    printErr(text) {
      const t = String(text || "");
      if (/error|fail|abort|exception/i.test(t)) {
        onStatus?.(`OpenCV: ${t.slice(0, 100)}`);
      }
    },
  };

  onStatus?.("OpenCV: מריץ JS עם WASM בזיכרון…");
  await injectScript(OPENCV_LOCAL);
  onStatus?.("OpenCV: JS רץ — מחכה ל־Mat…");
  return waitForMat(LOCAL_WAIT_MS, onStatus);
}

async function loadCdn(onStatus) {
  delete self.__OPENCV_WASM_URL;
  delete self.__OPENCV_MODULE;
  onStatus?.("OpenCV: מוריד CDN…");
  await injectScript(OPENCV_CDN);
  onStatus?.("OpenCV: CDN JS רץ — מחכה ל־Mat…");
  return waitForMat(CDN_WAIT_MS, onStatus);
}

async function fetchWasm(url, onStatus) {
  const t0 = Date.now();
  const res = await fetch(url, { cache: "default" });
  if (!res.ok) throw new Error(`WASM HTTP ${res.status} @ ${url.split("/").pop()}`);

  const len = Number(res.headers.get("content-length") || 0);
  if (!res.body || !len || !res.body.getReader) {
    const buf = await res.arrayBuffer();
    onStatus?.(`OpenCV: WASM הורד (${(buf.byteLength / 1e6).toFixed(1)}MB)`);
    return new Uint8Array(buf);
  }

  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    const sec = Math.round((Date.now() - t0) / 1000);
    const pct = Math.min(100, Math.round((received / len) * 100));
    if (sec % 1 === 0) {
      onStatus?.(
        `OpenCV: מוריד WASM ${pct}% (${(received / 1e6).toFixed(1)}/${(len / 1e6).toFixed(1)}MB)`
      );
    }
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  onStatus?.(`OpenCV: WASM הורד (${(out.byteLength / 1e6).toFixed(1)}MB)`);
  if (out.byteLength < 1_000_000) {
    throw new Error(`WASM קטן מדי (${out.byteLength}B) — כנראה קובץ שגוי`);
  }
  return out;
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

function clearInjectedScripts() {
  document
    .querySelectorAll("script[data-opencv-src]")
    .forEach((el) => el.remove());
  try {
    delete window.cv;
  } catch {
    window.cv = undefined;
  }
}

function injectScript(scriptUrl) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(
      `script[data-opencv-src="${scriptUrl}"]`
    );
    if (existing) {
      resolve();
      return;
    }
    const s = document.createElement("script");
    s.async = false;
    s.src = scriptUrl;
    s.dataset.opencvSrc = scriptUrl;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`טעינת סקריפט נכשלה: ${scriptUrl.split("/").pop()}`));
    document.head.appendChild(s);
  });
}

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

    if (isCvReady(window.cv)) {
      finish(window.cv);
      return;
    }

    // Prefer Module hook if present.
    const mod = window.cv;
    if (mod && typeof mod === "object") {
      const prev = mod.onRuntimeInitialized;
      mod.onRuntimeInitialized = function () {
        try {
          prev?.call?.(mod);
        } catch {
          // ignore
        }
        if (isCvReady(mod)) finish(mod);
        else if (isCvReady(window.cv)) finish(window.cv);
      };
    }

    const poll = setInterval(() => {
      if (isCvReady(window.cv)) {
        finish(window.cv);
        return;
      }
      const sec = Math.round((Date.now() - t0) / 1000);
      const cv = window.cv;
      const abort = self.__OPENCV_LAST_ABORT;
      if (abort) {
        fail(new Error(`WASM abort: ${abort}`));
        return;
      }
      const detail = !cv
        ? "אין cv עדיין"
        : `cv=${typeof cv} Mat=${typeof cv.Mat} run=${cv.calledRun ? "1" : "0"}`;
      // Same text → overlay + log stay in sync.
      onStatus?.(`OpenCV: ממתין ל־Mat… ${sec}s | ${detail}`);
    }, 500);

    const timer = setTimeout(() => {
      const cv = window.cv;
      const abort = self.__OPENCV_LAST_ABORT;
      fail(
        new Error(
          abort
            ? `WASM abort: ${abort}`
            : `פסק זמן אחרי ${Math.round(timeoutMs / 1000)}s (cv=${typeof cv}, Mat=${typeof cv?.Mat}, run=${cv?.calledRun ? 1 : 0})`
        )
      );
    }, timeoutMs);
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
