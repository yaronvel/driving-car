/**
 * Load OpenCV.js (Android + iOS).
 *
 * WASM compile runs in a Worker. The JS glue is fetched as text, then run from a
 * blob URL with async=true so a cached script cannot sync-block appendChild
 * (that was freezing the UI on "loading JS + instantiate" with no timer).
 */

export const OPENCV_LOCAL = new URL("../vendor/opencv.js", import.meta.url).href;
export const OPENCV_WASM = new URL("../vendor/opencv_js.wasm", import.meta.url).href;

const WAIT_MS = 40000;
const SCRIPT_LOAD_MS = 60000;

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
      onStatus?.("OpenCV: starting… 0s");

      const wasmBinary = await fetchWasm(OPENCV_WASM, onStatus);

      const compiled = await compileWasmInWorker(wasmBinary, onStatus);

      const cvRaw = await bootWithCompiledModule(compiled, onStatus);
      const cv = patchCvConstants(cvRaw);
      window.cv = cv;
      assertFns(cv);

      const sec = ((performance.now() - t0) / 1000).toFixed(1);
      onStatus?.(`OpenCV ready after ${sec}s`);
      return { cv, fromCache: false, source: "local", seconds: Number(sec) };
    } catch (e) {
      loadPromise = null;
      clearRuntime();
      throw e;
    }
  })();
  return loadPromise;
}

function wasmInstanceFrom(result) {
  if (!result) return null;
  if (result.exports) return result;
  if (result.instance?.exports) return result.instance;
  return null;
}

function startTimer(onStatus, label) {
  const t0 = Date.now();
  onStatus?.(`${label}… 0s`);
  const id = setInterval(() => {
    onStatus?.(`${label}… ${Math.round((Date.now() - t0) / 1000)}s`);
  }, 250);
  return () => clearInterval(id);
}

function yieldToUi() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setTimeout(resolve, 50));
    });
  });
}

async function bootWithCompiledModule(compiledModule, onStatus) {
  self.__OPENCV_LAST_ABORT = "";
  self.__OPENCV_MODULE = {
    onAbort(what) {
      self.__OPENCV_LAST_ABORT = String(what);
      onStatus?.(`OpenCV abort: ${String(what).slice(0, 100)}`);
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
            self.__OPENCV_LAST_ABORT = "instantiate returned no instance";
            return;
          }
          try {
            receiveInstance(instance);
          } catch (e) {
            self.__OPENCV_LAST_ABORT = String(e);
          }
        })
        .catch((err) => {
          self.__OPENCV_LAST_ABORT = String(err);
        });
      return {};
    },
  };

  // Fetch glue as text (UI stays alive), then eval via blob+async script.
  let stop = startTimer(onStatus, "OpenCV: downloading opencv.js");
  let code;
  try {
    const res = await fetch(OPENCV_LOCAL, { cache: "default" });
    if (!res.ok) throw new Error(`opencv.js HTTP ${res.status}`);
    code = await res.text();
  } finally {
    stop();
  }
  if (!code || code.length < 1000) {
    throw new Error("opencv.js download looked empty");
  }
  onStatus?.(`OpenCV: opencv.js downloaded (${(code.length / 1024).toFixed(0)}KB)`);

  await yieldToUi();
  stop = startTimer(
    onStatus,
    "OpenCV: evaluating JS (UI may pause; timer resumes after)"
  );
  await yieldToUi();

  try {
    await injectBlobScript(code, onStatus);
  } finally {
    stop();
  }

  if (self.__OPENCV_LAST_ABORT) {
    throw new Error(self.__OPENCV_LAST_ABORT);
  }

  stop = startTimer(onStatus, "OpenCV: waiting for Mat");
  try {
    return await waitForMat(WAIT_MS, onStatus);
  } finally {
    stop();
  }
}

function injectBlobScript(code, onStatus) {
  return new Promise((resolve, reject) => {
    document.querySelectorAll("script[data-opencv-src]").forEach((el) => el.remove());

    const blob = new Blob([code], { type: "application/javascript" });
    const blobUrl = URL.createObjectURL(blob);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(blobUrl);
      reject(new Error(`opencv.js evaluate timeout (${SCRIPT_LOAD_MS / 1000}s)`));
    }, SCRIPT_LOAD_MS);

    const s = document.createElement("script");
    // async so appendChild cannot sync-execute and freeze before timers paint
    s.async = true;
    s.src = blobUrl;
    s.dataset.opencvSrc = "blob:opencv.js";
    s.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(blobUrl);
      onStatus?.("OpenCV: opencv.js onload fired");
      resolve();
    };
    s.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(blobUrl);
      reject(new Error("Failed to evaluate opencv.js blob"));
    };
    document.head.appendChild(s);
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
      reject(new Error("Web Worker not available on this device"));
      return;
    }

    const stop = startTimer(onStatus, "OpenCV: compiling WASM in Worker");
    const to = setTimeout(() => {
      cleanup();
      reject(new Error("Worker compile timeout (90s)"));
    }, 90000);

    const cleanup = () => {
      stop();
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
      reject(new Error("Failed to transfer WASM to Worker"));
    }
  });
}

async function fetchWasm(url, onStatus) {
  const stop = startTimer(onStatus, "OpenCV: downloading WASM");
  try {
    const res = await fetch(url, { cache: "default" });
    if (!res.ok) throw new Error(`WASM HTTP ${res.status}`);
    const len = Number(res.headers.get("content-length") || 0);
    if (!res.body?.getReader || !len) {
      const buf = await res.arrayBuffer();
      onStatus?.(`OpenCV: WASM downloaded (${(buf.byteLength / 1e6).toFixed(1)}MB)`);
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
        onStatus?.(`OpenCV: downloading WASM ${pct}%`);
      }
    }
    const out = new Uint8Array(received);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    onStatus?.(`OpenCV: WASM downloaded (${(out.byteLength / 1e6).toFixed(1)}MB)`);
    if (out.byteLength < 1_000_000) {
      throw new Error(`WASM too small (${out.byteLength}B)`);
    }
    return out;
  } finally {
    stop();
  }
}

function isCvReady(cv) {
  return Boolean(cv && typeof cv.Mat === "function");
}

function assertFns(cv) {
  const missing = REQUIRED_FNS.filter(
    (name) => typeof cv[name] !== "function" && typeof cv[name] !== "object"
  );
  if (missing.length) throw new Error(`OpenCV missing: ${missing.join(", ")}`);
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
        `OpenCV: waiting for Mat… ${sec}s | cv=${typeof window.cv} run=${window.cv?.calledRun ? 1 : 0}`
      );
    }, 250);

    timer = setTimeout(() => {
      fail(
        new Error(
          `No Mat after ${Math.round(timeoutMs / 1000)}s — use floor-color algorithm`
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
