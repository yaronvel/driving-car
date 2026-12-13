/**
 * Main-thread client for opencvVisionWorker.js.
 * OpenCV never evaluates on the UI thread, so status timers keep moving.
 */

export const OPENCV_LOCAL = new URL("../vendor/opencv.js", import.meta.url).href;
export const OPENCV_WASM = new URL("../vendor/opencv_js.wasm", import.meta.url).href;
const WORKER_URL = new URL("./opencvVisionWorker.js", import.meta.url).href;

export class VisionWorkerClient {
  constructor() {
    this.worker = null;
    this.ready = false;
    this._seq = 1;
    this._pending = new Map();
    this.confidence = 0;
    this.inliers = 0;
  }

  /**
   * @param {(text: string) => void} onStatus
   */
  async init(onStatus) {
    if (this.ready) return this;
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
    }

    this.worker = new Worker(WORKER_URL);
    this.ready = false;

    await new Promise((resolve, reject) => {
      const failTimer = setTimeout(() => {
        reject(new Error("OpenCV worker boot timeout (120s)"));
      }, 120000);

      this.worker.onmessage = (ev) => {
        const msg = ev.data || {};
        if (msg.type === "status") {
          onStatus?.(msg.text);
          return;
        }
        if (msg.type === "ready") {
          clearTimeout(failTimer);
          this.ready = true;
          onStatus?.("OpenCV worker ready");
          resolve();
          return;
        }
        if (msg.type === "error") {
          clearTimeout(failTimer);
          reject(new Error(msg.message || "OpenCV worker failed"));
          return;
        }
        if (msg.type === "processResult" || msg.type === "resetOk") {
          const pending = this._pending.get(msg.id);
          if (!pending) return;
          this._pending.delete(msg.id);
          if (msg.error) pending.reject(new Error(msg.error));
          else pending.resolve(msg);
        }
      };
      this.worker.onerror = (err) => {
        clearTimeout(failTimer);
        reject(new Error(err.message || "OpenCV worker error"));
      };

      onStatus?.("OpenCV: starting worker… 0s");
      this.worker.postMessage({
        type: "boot",
        opencvJsUrl: OPENCV_LOCAL,
        wasmUrl: OPENCV_WASM,
      });
    });

    // After ready, route normal messages
    this.worker.onmessage = (ev) => {
      const msg = ev.data || {};
      if (msg.type === "status") {
        onStatus?.(msg.text);
        return;
      }
      if (msg.type === "processResult" || msg.type === "resetOk") {
        const pending = this._pending.get(msg.id);
        if (!pending) return;
        this._pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(msg.error));
        else pending.resolve(msg);
      }
    };

    return this;
  }

  _call(payload, transfer, timeoutMs = 8000) {
    const id = this._seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`OpenCV worker timeout (${timeoutMs}ms) on ${payload.type}`));
      }, timeoutMs);
      this._pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      try {
        this.worker.postMessage({ ...payload, id }, transfer || []);
      } catch (e) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(e);
      }
    });
  }

  reset() {
    if (!this.worker) return Promise.resolve();
    this.confidence = 0;
    this.inliers = 0;
    return this._call({ type: "reset" });
  }

  /**
   * Drop-in style process for app.js flow path.
   * Returns { tracks, detected } like FlowTracker.process.
   */
  async process(imageData, t, opts) {
    // Stash floorRoi on the client between process and estimate if used separately.
    this._lastOpts = opts;
    this._lastImage = imageData;
    this._lastT = t;
    // Actual work happens in processWithHomography when estimate is called,
    // or call processWithHomography from app. For compatibility, run track-only
    // path without H if estimate follows immediately with same frame — see facade.
    return this._trackOnly(imageData, t, opts);
  }

  async _trackOnly(imageData, t, opts, floorRoi) {
    const buffer = imageData.data.buffer.slice(
      imageData.data.byteOffset,
      imageData.data.byteOffset + imageData.data.byteLength
    );
    const msg = await this._call(
      {
        type: "process",
        width: imageData.width,
        height: imageData.height,
        t,
        opts: opts || {},
        floorRoi: floorRoi || {
          y0: 0,
          y1: imageData.height,
          width: imageData.width,
          height: imageData.height,
        },
        buffer,
      },
      [buffer]
    );
    this.confidence = msg.confidence ?? msg.Hres?.confidence ?? 0;
    this.inliers = msg.inliers ?? msg.Hres?.inliers ?? 0;
    this._lastHres = msg.Hres;
    return {
      tracks: msg.tracks || [],
      detected: msg.detected || 0,
      Hres: msg.Hres,
    };
  }

  /**
   * Combined track + homography (preferred — one worker round-trip).
   */
  async processFrame(imageData, t, opts, floorRoi) {
    return this._trackOnly(imageData, t, opts, floorRoi);
  }

  /** Compatibility with FloorHomography.estimate after process(). */
  estimate(_tracks, floorRoi) {
    // If process() was just called, worker already computed H with a default ROI.
    // Re-run with proper floorRoi for correctness.
    if (!this._lastImage) {
      return this._lastHres || { ok: false, H: null, inlierMask: [], confidence: 0 };
    }
    // Sync API expected by old code — we need async. App will be updated to await processFrame.
    return this._lastHres || { ok: false, H: null, inlierMask: [], confidence: 0 };
  }
}

export function patchCvConstants(cv) {
  return cv;
}

export function termCriteriaType(cv) {
  if (!cv) return 1 | 2;
  if (cv.TERM_CRITERIA_COUNT == null) cv.TERM_CRITERIA_COUNT = 1;
  if (cv.TERM_CRITERIA_EPS == null) cv.TERM_CRITERIA_EPS = 2;
  return cv.TERM_CRITERIA_COUNT | cv.TERM_CRITERIA_EPS;
}

export function safeDelete(mat) {
  try {
    mat?.delete?.();
  } catch {
    // ignore
  }
}
