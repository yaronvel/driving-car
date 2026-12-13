/**
 * Load OpenCV.js (Android + iOS).
 *
 * WASM *compile* is done in a Web Worker so the UI thread stays responsive
 * (counters + timeouts keep working). Then we instantiate on the main thread
 * via Module.instantiateWasm with the precompiled module.
 */

export const OPENCV_LOCAL = new URL("../vendor/opencv.js", import.meta.url).href;
export const OPENCV_WASM = new URL("../vendor/opencv_js.wasm", import.meta.url).href;
export const OPENCV_CDN =
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";

const LOCAL_WAIT_MS = 45000;
const CDN_WAIT_MS = 90000;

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
        onStatus?.("OpenCV: עובר ל־CDN…");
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
      loadPromise = null;
      throw e;
    }
  })();
  return loadPromise;
}

async function loadLocal(onStatus) {
  onStatus?.("OpenCV: מוריד WASM…");
  const wasmBinary = await fetchWasm(OPENCV_WASM, onStatus);

  onStatus?.("OpenCV: מקמפל WASM ב־Worker (המסך לא אמור לקפוא)…");
  const compiledModule = await compileWasmInWorker(wasmBinary, onStatus);

  self.__OPENCV_LAST_ABORT = "";
  self.__OPENCV_MODULE = {
    instantiateWasm(imports, receiveInstance) {
      WebAssembly.instantiate(compiledModule, imports)
        .then((result) => {
          receiveInstance(result.instance, compiledModule);
        })
        .catch((err) => {
          self.__OPENCV_LAST_ABORT = String(err);
          onStatus?.(`instantiate נכשל: ${String(err).slice(0, 80)}`);
        });
      return {}; // async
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

  onStatus?.("OpenCV: מריץ JS…");
  await injectScript(OPENCV_LOCAL);
  onStatus?.("OpenCV: מחכה ל־Mat… 0s");
  return waitForMat(LOCAL_WAIT_MS, onStatus);
}

async function loadCdn(onStatus) {
  delete self.__OPENCV_MODULE;
  delete self.__OPENCV_WASM_URL;
  onStatus?.("OpenCV: מוריד CDN…");
  await injectScript(OPENCV_CDN);
  onStatus?.("OpenCV: CDN — מחכה ל־Mat… 0s");
  return waitForMat(CDN_WAIT_MS, onStatus);
}

/**
 * Compile off the main thread so timers/UI keep running.
 */
function compileWasmInWorker(wasmBinary, onStatus) {
  return new Promise((resolve, reject) => {
    const source = `
      self.onmessage = async (ev) => {
        try {
          const bytes = ev.data;
          const mod = await WebAssembly.compile(bytes);
          self.postMessage({ ok: true, module: mod });
        } catch (err) {
          self.postMessage({ ok: false, error: String(err && err.message || err) });
        }
      };
    `;
    let worker;
    try {
      const blob = new Blob([source], { type: "application/javascript" });
      worker = new Worker(URL.createObjectURL(blob));
    } catch (e) {
      // Some WebViews block blob workers — compile on main as last resort.
      onStatus?.("OpenCV: Worker נחסם — מקמפל בשרשור הראשי…");
      const t0 = Date.now();
      const iv = setInterval(() => {
        onStatus?.(
          `OpenCV: מקמפל על השרשור הראשי… ${Math.round((Date.now() - t0) / 1000)}s (עלול לקפוא)`
        );
      }, 500);
      WebAssembly.compile(wasmBinary.buffer || wasmBinary)
        .then((mod) => {
          clearInterval(iv);
          resolve(mod);
        })
        .catch((err) => {
          clearInterval(iv);
          reject(err);
        });
      return;
    }

    const t0 = Date.now();
    const iv = setInterval(() => {
      onStatus?.(
        `OpenCV: מקמפל WASM ב־Worker… ${Math.round((Date.now() - t0) / 1000)}s`
      );
    }, 500);

    const failTimer = setTimeout(() => {
      clearInterval(iv);
      try {
        worker.terminate();
      } catch {
        // ignore
      }
      reject(new Error("פסק זמן קימפול WASM ב־Worker (90s)"));
    }, 90000);

    worker.onmessage = (ev) => {
      clearInterval(iv);
      clearTimeout(failTimer);
      try {
        worker.terminate();
      } catch {
        // ignore
      }
      if (ev.data?.ok && ev.data.module) resolve(ev.data.module);
      else reject(new Error(ev.data?.error || "קימפול WASM נכשל"));
    };
    worker.onerror = (err) => {
      clearInterval(iv);
      clearTimeout(failTimer);
      try {
        worker.terminate();
      } catch {
        // ignore
      }
      reject(new Error(err.message || "Worker error"));
    };

    // Copy bytes — don't transfer the only buffer we might still need.
    const copy = wasmBinary.slice();
    worker.postMessage(copy.buffer, [copy.buffer]);
  });
}

async function fetchWasm(url, onStatus) {
  const t0 = Date.now();
  const res = await fetch(url, { cache: "default" });
  if (!res.ok) throw new Error(`WASM HTTP ${res.status}`);

  const len = Number(res.headers.get("content-length") || 0);
  if (!res.body?.getReader || !len) {
    const buf = await res.arrayBuffer();
    onStatus?.(`OpenCV: WASM הורד (${(buf.byteLength / 1e6).toFixed(1)}MB)`);
    return new Uint8Array(buf);
  }

  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  let lastPct = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    const pct = Math.min(100, Math.round((received / len) * 100));
    if (pct !== lastPct && pct % 5 === 0) {
      lastPct = pct;
      const sec = Math.round((Date.now() - t0) / 1000);
      onStatus?.(
        `OpenCV: מוריד WASM ${pct}% (${(received / 1e6).toFixed(1)}MB, ${sec}s)`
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
    throw new Error(`WASM קטן מדי (${out.byteLength}B)`);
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
  document.querySelectorAll("script[data-opencv-src]").forEach((el) => el.remove());
  try {
    delete window.cv;
  } catch {
    window.cv = undefined;
  }
}

function injectScript(scriptUrl) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[data-opencv-src="${scriptUrl}"]`)) {
      resolve();
      return;
    }
    const s = document.createElement("script");
    s.async = false;
    s.src = scriptUrl;
    s.dataset.opencvSrc = scriptUrl;
    s.onload = () => resolve();
    s.onerror = () =>
      reject(new Error(`טעינת סקריפט נכשלה: ${scriptUrl.split("/").pop()}`));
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
      if (self.__OPENCV_LAST_ABORT) {
        fail(new Error(`WASM abort: ${self.__OPENCV_LAST_ABORT}`));
        return;
      }
      const sec = Math.round((Date.now() - t0) / 1000);
      const cv = window.cv;
      onStatus?.(
        `OpenCV: מחכה ל־Mat… ${sec}s | cv=${typeof cv} run=${cv?.calledRun ? 1 : 0}`
      );
    }, 500);

    const timer = setTimeout(() => {
      fail(
        new Error(
          `פסק זמן Mat אחרי ${Math.round(timeoutMs / 1000)}s (cv=${typeof window.cv})`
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
