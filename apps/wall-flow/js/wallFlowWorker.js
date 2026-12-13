/* Classic worker: load OpenCV, run wall_flow_v3 estimate on two frames. */
/* global importScripts, cv, wallFlowEstimate */

const ALGO_URL = new URL("./wallFlowAlgo.js?v=0.1.2", self.location.href).href;

function postStatus(text) {
  self.postMessage({ type: "status", text: text });
}

function wasmInstanceFrom(result) {
  if (!result) return null;
  if (result.exports) return result;
  if (result.instance && result.instance.exports) return result.instance;
  return null;
}

function isCvReady(c) {
  return !!(c && typeof c.Mat === "function");
}

function patchCv(c) {
  if (c.TERM_CRITERIA_COUNT == null) c.TERM_CRITERIA_COUNT = 1;
  if (c.TERM_CRITERIA_ITER == null) c.TERM_CRITERIA_ITER = 1;
  if (c.TERM_CRITERIA_EPS == null) c.TERM_CRITERIA_EPS = 2;
  if (c.COLOR_RGBA2GRAY == null) c.COLOR_RGBA2GRAY = 11;
  if (c.COLOR_BGR2RGBA == null) c.COLOR_BGR2RGBA = 2;
  if (c.COLOR_GRAY2BGR == null) c.COLOR_GRAY2BGR = 8;
  try {
    if (typeof c.then === "function") delete c.then;
  } catch (_) {}
  return c;
}

async function boot(opencvJsUrl, wasmUrl) {
  postStatus("Downloading WASM…");
  const wasmRes = await fetch(wasmUrl);
  if (!wasmRes.ok) throw new Error("WASM HTTP " + wasmRes.status);
  const wasmBuf = await wasmRes.arrayBuffer();
  postStatus("Compiling WASM (" + (wasmBuf.byteLength / 1e6).toFixed(1) + "MB)…");
  const compiled = await WebAssembly.compile(wasmBuf);

  self.__OPENCV_LAST_ABORT = "";
  self.__OPENCV_MODULE = {
    onAbort: function (what) {
      self.__OPENCV_LAST_ABORT = String(what);
    },
    instantiateWasm: function (imports, receiveInstance) {
      WebAssembly.instantiate(compiled, imports)
        .then(function (result) {
          const instance = wasmInstanceFrom(result);
          if (!instance) {
            self.__OPENCV_LAST_ABORT = "no instance";
            return;
          }
          try {
            receiveInstance(instance);
          } catch (e) {
            self.__OPENCV_LAST_ABORT = String(e);
          }
        })
        .catch(function (err) {
          self.__OPENCV_LAST_ABORT = String(err);
        });
      return {};
    },
  };

  postStatus("Loading opencv.js…");
  importScripts(opencvJsUrl);
  importScripts(ALGO_URL);

  const t0 = Date.now();
  while (!isCvReady(self.cv)) {
    if (self.__OPENCV_LAST_ABORT) throw new Error(self.__OPENCV_LAST_ABORT);
    if (Date.now() - t0 > 90000) throw new Error("OpenCV Mat timeout");
    postStatus("Waiting for Mat… " + Math.round((Date.now() - t0) / 1000) + "s");
    await new Promise(function (r) {
      setTimeout(r, 100);
    });
  }
  self.cv = patchCv(self.cv);
  postStatus("OpenCV ready");
  self.postMessage({ type: "ready" });
}

/** Decode image file bytes via createImageBitmap (this opencv.js build has no imdecode). */
async function grayFromFileBytes(cv, buffer) {
  const blob = new Blob([buffer]);
  const bitmap = await createImageBitmap(blob);
  const w = bitmap.width;
  const h = bitmap.height;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const mat = new cv.Mat(h, w, cv.CV_8UC4);
  mat.data.set(rgba);
  const gray = new cv.Mat();
  cv.cvtColor(mat, gray, cv.COLOR_RGBA2GRAY);
  mat.delete();
  return gray;
}

function grayFromRgba(cv, buffer, width, height) {
  const mat = new cv.Mat(height, width, cv.CV_8UC4);
  mat.data.set(new Uint8ClampedArray(buffer));
  const gray = new cv.Mat();
  cv.cvtColor(mat, gray, cv.COLOR_RGBA2GRAY);
  mat.delete();
  return gray;
}

self.onmessage = async function (ev) {
  const msg = ev.data || {};
  try {
    if (msg.type === "boot") {
      await boot(msg.opencvJsUrl, msg.wasmUrl);
      return;
    }
    if (msg.type === "estimate") {
      postStatus("Running wall_flow…");
      const cv = self.cv;
      let a;
      let b;
      if (msg.fileA && msg.fileB) {
        a = await grayFromFileBytes(cv, msg.fileA);
        b = await grayFromFileBytes(cv, msg.fileB);
      } else {
        a = grayFromRgba(cv, msg.bufferA, msg.widthA, msg.heightA);
        b = grayFromRgba(cv, msg.bufferB, msg.widthB, msg.heightB);
      }
      if (a.rows !== b.rows || a.cols !== b.cols) {
        const msgDim =
          "Use photos with the same dimensions and orientation. Got " +
          a.cols +
          "x" +
          a.rows +
          " vs " +
          b.cols +
          "x" +
          b.rows;
        a.delete();
        b.delete();
        throw new Error(msgDim);
      }
      const result = self.wallFlowEstimate(cv, a, b);
      a.delete();
      b.delete();
      const plot = result.plotRgba;
      self.postMessage(
        {
          type: "result",
          id: msg.id,
          text: result.text,
          width: result.width,
          height: result.height,
          plot: plot.buffer,
        },
        [plot.buffer]
      );
      postStatus("Done");
      return;
    }
  } catch (e) {
    self.postMessage({
      type: "error",
      id: msg.id,
      message: String(e && e.message ? e.message : e),
    });
  }
};
