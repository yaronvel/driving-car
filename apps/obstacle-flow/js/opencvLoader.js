/**
 * OpenCV loads only inside opencvVisionWorker.js (never on the UI thread).
 * That keeps status timers moving on Android/iOS.
 */

import { VisionWorkerClient } from "./visionWorkerClient.js";

export {
  OPENCV_LOCAL,
  OPENCV_WASM,
  patchCvConstants,
  termCriteriaType,
  safeDelete,
} from "./visionWorkerClient.js";

let loadPromise = null;
let client = null;

/**
 * Boot OpenCV in a Worker. Resolves to { cv: client, client, seconds, source }.
 * `cv` is the worker client (not a real OpenCV Module) for API compatibility.
 */
export function loadOpenCv(onStatus) {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    try {
      if (client?.ready) {
        return { cv: client, client, fromCache: true, source: "worker", seconds: 0 };
      }
      const t0 = performance.now();
      const c = new VisionWorkerClient();
      await c.init(onStatus);
      client = c;
      const sec = ((performance.now() - t0) / 1000).toFixed(1);
      onStatus?.(`OpenCV ready after ${sec}s (worker)`);
      return {
        cv: client,
        client,
        fromCache: false,
        source: "worker",
        seconds: Number(sec),
      };
    } catch (e) {
      loadPromise = null;
      client = null;
      throw e;
    }
  })();
  return loadPromise;
}

export function getVisionClient() {
  return client;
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
