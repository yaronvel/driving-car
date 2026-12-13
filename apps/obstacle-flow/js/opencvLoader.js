/**
 * Load OpenCV.js (Android + iOS).
 *
 * Compile WASM in a Worker, then instantiate on the main thread via
 * Module.instantiateWasm. No CDN / no main-thread compile-from-bytes
 * (those freeze Android so timers stop at 0s).
 */

export const OPENCV_LOCAL = new URL("../vendor/opencv.js", import.meta.url).href;
export const OPENCV_WASM = new URL("../vendor/opencv_js.wasm", import.meta.url).href;

const WAIT_MS = 40000;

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
      onStatus?.("OpenCV: מוריד WASM…");
      const wasmBinary = await fetchWasm(OPENCV_WASM, onStatus);

      onStatus?.("OpenCV: מקמפל ב־Worker…");
      const compiled = await compileWasmInWorker(wasmBinary, onStatus);

      onStatus?.("OpenCV: instantiate + טעינת JS…");
      const cvRaw = await bootWithCompiledModule(compiled, onStatus);
      const cv = patchCvConstants(cvRaw);
      window.cv = cv;
      assertFns(cv);

      const sec = ((performance.now() - t0) / 1000).toFixed(1);
      onStatus?.(`OpenCV מוכן אחרי ${sec} שנ׳`);
      return { cv, fromCache: false, source: "local", seconds: Number(sec) };
    } catch (e) {
      loadPromise = null;
      clearRuntime();
      throw e;
    }
  })();
  return loadPromise;
}

/**
 * Android WebViews disagree on instantiate() return shape:
 * sometimes { instance, module }, sometimes the Instance itself.
 */
function wasmInstanceFrom(result) {
  if (!result) return null;
  if (result.exports) return result; // already an Instance
  if (result.instance?.exports) return result.instance;
  return null;
}

function bootWithCompiledModule(compiledModule, onStatus) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const fail = (err) => {
      if (finished) return;
      finished = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const ok = (cv) => {
      if (finished) return;
      finished = true;
      resolve(cv);
    };

    self.__OPENCV_LAST_ABORT = "";
    self.__OPENCV_MODULE = {
      onAbort(what) {
        self.__OPENCV_LAST_ABORT = String(what);
        onStatus?.(`OpenCV abort: ${String(what).slice(0, 100)}`);
        fail(new Error(String(what)));
      },
      printErr(text) {
        const t = String(text || "");
        if (/error|fail|abort|exception/i.test(t)) {
          onStatus?.(`OpenCV err: ${t.slice(0, 100)}`);
        }
      },
      instantiateWasm(imports, receiveInstance) {
        WebAssembly.instantiate(compiledModule, imports)
          .then((result) => {
            const instance = wasmInstanceFrom(result);
            if (!instance) {
              fail(
                new Error(
                  "instantiate לא החזיר instance (WebView). נסה דפדפן אחר או צבע רצפה."
                )
              );
              return;
            }
            try {
              // One-arg form is safest across emscripten builds.
              receiveInstance(instance);
            } catch (e) {
              fail(e);
            }
          })
          .catch((err) => fail(err));
        // Empty object = async instantiate for this OpenCV/emscripten build.
        // (Returning false left Module.asm falsy and broke init on some devices.)
        return {};
      },
    };

    injectScript(OPENCV_LOCAL)
      .then(() => waitForMat(WAIT_MS, onStatus))
      .then(ok)
      .catch(fail);
  });
}

function compileWasmInWorker(wasmBinary, onStatus) {
  return new Promise((resolve, reject) => {
    const source = `
      self.onmessage = async (ev) => {
        try {
          const mod = await WebAssembly.compile(ev.data);
          self.postMessage({ ok: true, module: mod });
        } catch (err) {
          self.postMessage({ ok: false, error: String(err && err.message || err) });
        }
      };
    `;
    let worker;
    try {
      worker = new Worker(
        URL.createObjectURL(new Blob([source], { type: "application/javascript" }))
      );
    } catch (e) {
      reject(new Error("Worker לא זמין במכשיר הזה"));
      return;
    }

    const t0 = Date.now();
    const iv = setInterval(() => {
      onStatus?.(
        `OpenCV: מקמפל ב־Worker… ${Math.round((Date.now() - t0) / 1000)}s`
      );
    }, 400);

    const to = setTimeout(() => {
      cleanup();
      reject(new Error("פסק זמן קימפול Worker (90s)"));
    }, 90000);

    const cleanup = () => {
      clearInterval(iv);
      clearTimeout(to);
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    };

    worker.onmessage = (ev) => {
      cleanup();
      if (ev.data?.ok && ev.data.module) resolve(ev.data.module);
      else reject(new Error(ev.data?.error || "compile failed"));
    };
    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || "worker error"));
    };

    const copy = wasmBinary.slice();
    try {
      worker.postMessage(copy.buffer, [copy.buffer]);
    } catch (e) {
      cleanup();
      reject(new Error("העברת WASM ל־Worker נכשלה"));
    }
  });
}

async function fetchWasm(url, onStatus) {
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
    if (pct >= lastPct + 5) {
      lastPct = pct;
      onStatus?.(`OpenCV: מוריד WASM ${pct}%`);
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
  if (missing.length) throw new Error(`OpenCV חסר: ${missing.join(", ")}`);
}

function clearRuntime() {
  document.querySelectorAll("script[data-opencv-src]").forEach((el) => el.remove());
  try {
    delete window.cv;
  } catch {
    window.cv = undefined;
  }
  try {
    delete self.__OPENCV_MODULE;
  } catch {
    self.__OPENCV_MODULE = undefined;
  }
  self.__OPENCV_LAST_ABORT = "";
}

function injectScript(scriptUrl) {
  return new Promise((resolve, reject) => {
    document.querySelectorAll("script[data-opencv-src]").forEach((el) => el.remove());
    const s = document.createElement("script");
    s.async = false;
    s.src = scriptUrl;
    s.dataset.opencvSrc = scriptUrl;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("טעינת opencv.js נכשלה"));
    document.head.appendChild(s);
  });
}

function waitForMat(timeoutMs, onStatus) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    let settled = false;
    let poll = null;
    let timer = null;

    const done = (cv) => {
      if (settled) return;
      settled = true;
      if (poll != null) clearInterval(poll);
      if (timer != null) clearTimeout(timer);
      resolve(cv);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (poll != null) clearInterval(poll);
      if (timer != null) clearTimeout(timer);
      reject(err);
    };

    if (isCvReady(window.cv)) {
      done(window.cv);
      return;
    }

    if (window.cv && typeof window.cv === "object") {
      const prev = window.cv.onRuntimeInitialized;
      window.cv.onRuntimeInitialized = function () {
        try {
          prev?.call?.(window.cv);
        } catch {
          // ignore
        }
        if (isCvReady(window.cv)) done(window.cv);
      };
    }

    poll = setInterval(() => {
      if (isCvReady(window.cv)) {
        done(window.cv);
        return;
      }
      if (self.__OPENCV_LAST_ABORT) {
        fail(new Error(String(self.__OPENCV_LAST_ABORT)));
        return;
      }
      const sec = Math.round((Date.now() - t0) / 1000);
      onStatus?.(
        `OpenCV: מחכה ל־Mat… ${sec}s | cv=${typeof window.cv} run=${window.cv?.calledRun ? 1 : 0}`
      );
    }, 400);

    timer = setTimeout(() => {
      fail(
        new Error(
          `אין Mat אחרי ${Math.round(timeoutMs / 1000)}s — עבור לצבע רצפה`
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
