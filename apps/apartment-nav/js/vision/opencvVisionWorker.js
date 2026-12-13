/* Classic worker: load OpenCV off the main thread (keeps UI timers alive). */
/* global cv, importScripts */

let ready = false;
let tracks = [];
let nextId = 1;
let prevGray = null;
let prevPts = null;
let gray = null;
let fbEnabled = true;

let lastH = null;
let confidence = 0;
let inliersCount = 0;

function postStatus(text) {
  self.postMessage({ type: "status", text });
}

function safeDelete(mat) {
  try {
    mat?.delete?.();
  } catch (_) {
    /* ignore */
  }
}

function termCriteriaType(c) {
  if (c.TERM_CRITERIA_COUNT == null) c.TERM_CRITERIA_COUNT = 1;
  if (c.TERM_CRITERIA_EPS == null) c.TERM_CRITERIA_EPS = 2;
  return c.TERM_CRITERIA_COUNT | c.TERM_CRITERIA_EPS;
}

function patchCv(c) {
  if (c.TERM_CRITERIA_COUNT == null) c.TERM_CRITERIA_COUNT = 1;
  if (c.TERM_CRITERIA_ITER == null) c.TERM_CRITERIA_ITER = 1;
  if (c.TERM_CRITERIA_EPS == null) c.TERM_CRITERIA_EPS = 2;
  if (c.COLOR_RGBA2GRAY == null) c.COLOR_RGBA2GRAY = 11;
  try {
    if (typeof c.then === "function") delete c.then;
  } catch (_) {
    /* ignore */
  }
  return c;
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

async function waitForMat(timeoutMs) {
  const t0 = Date.now();
  while (!isCvReady(self.cv)) {
    if (Date.now() - t0 > timeoutMs) {
      throw new Error("No Mat in worker after timeout");
    }
    postStatus(
      `OpenCV worker: waiting for Mat… ${Math.round((Date.now() - t0) / 1000)}s`
    );
    await new Promise((r) => setTimeout(r, 100));
  }
  self.cv = patchCv(self.cv);
}

async function boot(opencvJsUrl, wasmUrl) {
  postStatus("OpenCV worker: downloading WASM… 0s");
  const t0 = Date.now();
  const tick = setInterval(() => {
    postStatus(
      `OpenCV worker: downloading/compiling… ${Math.round((Date.now() - t0) / 1000)}s`
    );
  }, 250);

  try {
    const wasmRes = await fetch(wasmUrl);
    if (!wasmRes.ok) throw new Error(`WASM HTTP ${wasmRes.status}`);
    const wasmBuf = await wasmRes.arrayBuffer();
    postStatus(
      `OpenCV worker: compiling WASM (${(wasmBuf.byteLength / 1e6).toFixed(1)}MB)…`
    );
    const compiled = await WebAssembly.compile(wasmBuf);

    self.__OPENCV_LAST_ABORT = "";
    self.__OPENCV_MODULE = {
      onAbort(what) {
        self.__OPENCV_LAST_ABORT = String(what);
      },
      instantiateWasm(imports, receiveInstance) {
        WebAssembly.instantiate(compiled, imports)
          .then((result) => {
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
          .catch((err) => {
            self.__OPENCV_LAST_ABORT = String(err);
          });
        return {};
      },
    };

    postStatus("OpenCV worker: importScripts(opencv.js)…");
    importScripts(opencvJsUrl);
    clearInterval(tick);

    if (self.__OPENCV_LAST_ABORT) {
      throw new Error(self.__OPENCV_LAST_ABORT);
    }
    await waitForMat(90000);
    if (typeof self.cv.matFromImageData !== "function") {
      throw new Error("cv.matFromImageData missing");
    }
    ready = true;
    postStatus("OpenCV worker: ready");
    self.postMessage({ type: "ready" });
  } catch (e) {
    clearInterval(tick);
    self.postMessage({ type: "error", message: String(e && e.message ? e.message : e) });
  }
}

function resetVision() {
  safeDelete(prevGray);
  safeDelete(gray);
  safeDelete(prevPts);
  prevGray = null;
  gray = null;
  prevPts = null;
  tracks = [];
  nextId = 1;
  lastH = null;
  confidence = 0;
  inliersCount = 0;
}

function syncPrevPts() {
  const c = self.cv;
  safeDelete(prevPts);
  if (!tracks.length) {
    prevPts = new c.Mat(0, 1, c.CV_32FC2);
    return;
  }
  const arr = [];
  for (let i = 0; i < tracks.length; i++) {
    arr.push(tracks[i].x, tracks[i].y);
  }
  prevPts = c.matFromArray(tracks.length, 1, c.CV_32FC2, arr);
}

function detect(maxFeat, floorY0, floorY1, w, h, append) {
  const c = self.cv;
  const gridCols = 6;
  const gridRows = 4;
  const perCell = Math.max(2, Math.floor(maxFeat / (gridCols * gridRows)));
  const existing = append ? tracks.slice() : [];
  const occupied = existing.map((t) => ({ x: t.x, y: t.y }));
  const cellW = w / gridCols;
  const cellH = h / gridRows;
  const newTracks = [];

  for (let gy = 0; gy < gridRows; gy++) {
    for (let gx = 0; gx < gridCols; gx++) {
      const x0 = Math.floor(gx * cellW);
      const y0 = Math.floor(gy * cellH);
      const x1 = Math.floor((gx + 1) * cellW);
      const y1 = Math.floor((gy + 1) * cellH);
      const roi = gray.roi(
        new c.Rect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0))
      );
      const corners = new c.Mat();
      const inFloorBand =
        floorY0 != null && y1 > floorY0 && y0 < (floorY1 != null ? floorY1 : h);
      const budget = inFloorBand ? perCell + 2 : perCell;
      const mask = new c.Mat();
      c.goodFeaturesToTrack(roi, corners, budget, 0.01, 6, mask, 3, false, 0.04);
      for (let i = 0; i < corners.rows; i++) {
        const x = corners.data32F[i * 2] + x0;
        const y = corners.data32F[i * 2 + 1] + y0;
        let near = false;
        for (let k = 0; k < occupied.length; k++) {
          if (Math.hypot(occupied[k].x - x, occupied[k].y - y) < 6) {
            near = true;
            break;
          }
        }
        if (near) continue;
        occupied.push({ x, y });
        newTracks.push({
          id: nextId++,
          x,
          y,
          prevX: x,
          prevY: y,
          age: 0,
          history: [],
          err: 0,
        });
      }
      mask.delete();
      corners.delete();
      roi.delete();
    }
  }
  tracks = append ? existing.concat(newTracks) : newTracks;
  if (tracks.length > maxFeat) {
    tracks.sort((a, b) => (b.age || 0) - (a.age || 0) || b.y - a.y);
    tracks = tracks.slice(0, maxFeat);
  }
}

function trackFrame(imageData, t, opts) {
  const c = self.cv;
  const w = imageData.width;
  const h = imageData.height;
  const maxFeat = opts.maxFeatures || 120;
  fbEnabled = opts.enableFbCheck !== false;

  const rgba = c.matFromImageData(imageData);
  if (!gray) gray = new c.Mat();
  c.cvtColor(rgba, gray, c.COLOR_RGBA2GRAY);
  rgba.delete();

  if (!prevGray) {
    prevGray = gray.clone();
    detect(maxFeat, opts.floorPriorityY0, opts.floorPriorityY1, w, h, false);
    syncPrevPts();
    return { tracks, detected: tracks.length };
  }

  if (!prevPts || prevPts.rows < 1) {
    detect(maxFeat, opts.floorPriorityY0, opts.floorPriorityY1, w, h, false);
    syncPrevPts();
    prevGray.delete();
    prevGray = gray.clone();
    return { tracks, detected: tracks.length };
  }

  const nextPts = new c.Mat();
  const status = new c.Mat();
  const err = new c.Mat();
  const win = new c.Size(opts.lkWin || 15, opts.lkWin || 15);
  const criteria = new c.TermCriteria(termCriteriaType(c), opts.lkIters || 15, 0.03);

  c.calcOpticalFlowPyrLK(
    prevGray,
    gray,
    prevPts,
    nextPts,
    status,
    err,
    win,
    opts.lkMaxLevel != null ? opts.lkMaxLevel : 2,
    criteria
  );

  let fbStatus = null;
  let fbBack = null;
  if (fbEnabled && tracks.length <= 90) {
    fbBack = new c.Mat();
    fbStatus = new c.Mat();
    const fbErr = new c.Mat();
    c.calcOpticalFlowPyrLK(
      gray,
      prevGray,
      nextPts,
      fbBack,
      fbStatus,
      fbErr,
      win,
      opts.lkMaxLevel != null ? opts.lkMaxLevel : 2,
      criteria
    );
    fbErr.delete();
  }

  const surviving = [];
  const n = prevPts.rows;
  for (let i = 0; i < n; i++) {
    const st = status.data[i];
    const e = err.data32F ? err.data32F[i] : err.data[i];
    const x0 = prevPts.data32F[i * 2];
    const y0 = prevPts.data32F[i * 2 + 1];
    const x1 = nextPts.data32F[i * 2];
    const y1 = nextPts.data32F[i * 2 + 1];
    if (!st) continue;
    if (e > 12) continue;
    if (x1 < 2 || y1 < 2 || x1 > w - 3 || y1 > h - 3) continue;
    if (fbBack && fbStatus) {
      if (!fbStatus.data[i]) continue;
      const bx = fbBack.data32F[i * 2];
      const by = fbBack.data32F[i * 2 + 1];
      if (Math.hypot(bx - x0, by - y0) > 3.5) continue;
    }
    const tr = tracks[i] || { id: nextId++, age: 0, history: [] };
    tr.x = x1;
    tr.y = y1;
    tr.prevX = x0;
    tr.prevY = y0;
    tr.age = (tr.age || 0) + 1;
    tr.err = e;
    tr.history = tr.history || [];
    tr.history.push({ x: x1, y: y1, t });
    if (tr.history.length > 8) tr.history.shift();
    surviving.push(tr);
  }

  status.delete();
  err.delete();
  nextPts.delete();
  safeDelete(fbBack);
  safeDelete(fbStatus);

  tracks = surviving;
  if (tracks.length < maxFeat * 0.55) {
    detect(maxFeat, opts.floorPriorityY0, opts.floorPriorityY1, w, h, true);
  }
  syncPrevPts();
  prevGray.delete();
  prevGray = gray.clone();
  return { tracks, detected: tracks.length };
}

function applyH(H, x, y) {
  const X = H[0] * x + H[1] * y + H[2];
  const Y = H[3] * x + H[4] * y + H[5];
  const Z = H[6] * x + H[7] * y + H[8];
  if (Math.abs(Z) < 1e-9) return { x, y };
  return { x: X / Z, y: Y / Z };
}

function estimateH(trackList, floorRoi) {
  const c = self.cv;
  const candidates = [];
  for (let i = 0; i < trackList.length; i++) {
    const tr = trackList[i];
    if (tr.prevX == null) continue;
    const inFloor =
      tr.prevY >= floorRoi.y0 &&
      tr.prevY <= floorRoi.y1 &&
      tr.y >= floorRoi.y0 - 8;
    candidates.push({ tr, inFloor });
  }
  const floorFirst = candidates.filter((x) => x.inFloor);
  const pool = floorFirst.length >= 8 ? floorFirst : candidates;
  if (pool.length < 8) {
    confidence = 0;
    lastH = null;
    return { ok: false, H: null, inlierMask: [], confidence: 0, inliers: 0 };
  }

  const src = [];
  const dst = [];
  const indexMap = [];
  for (let i = 0; i < pool.length; i++) {
    const item = pool[i];
    const reps = item.inFloor ? 2 : 1;
    for (let r = 0; r < reps; r++) {
      src.push(item.tr.prevX, item.tr.prevY);
      dst.push(item.tr.x, item.tr.y);
      indexMap.push(item.tr);
    }
  }
  const n = src.length / 2;
  const srcMat = c.matFromArray(n, 1, c.CV_32FC2, src);
  const dstMat = c.matFromArray(n, 1, c.CV_32FC2, dst);
  const mask = new c.Mat();
  let Hmat = null;
  try {
    const method = typeof c.RANSAC === "number" ? c.RANSAC : 8;
    Hmat = c.findHomography(srcMat, dstMat, method, 3.0, mask);
  } catch (_) {
    srcMat.delete();
    dstMat.delete();
    mask.delete();
    confidence = 0;
    return { ok: false, H: null, inlierMask: [], confidence: 0, inliers: 0 };
  }

  if (!Hmat || Hmat.empty() || Hmat.rows !== 3) {
    safeDelete(Hmat);
    srcMat.delete();
    dstMat.delete();
    mask.delete();
    confidence = 0;
    lastH = null;
    return { ok: false, H: null, inlierMask: [], confidence: 0, inliers: 0 };
  }

  const H = new Float64Array(9);
  try {
    for (let r = 0; r < 3; r++) {
      for (let col = 0; col < 3; col++) {
        H[r * 3 + col] = Hmat.doubleAt(r, col);
      }
    }
  } catch (_) {
    const srcH = Hmat.data64F || Hmat.data32F;
    for (let i = 0; i < 9; i++) H[i] = srcH[i];
  }

  const det =
    H[0] * (H[4] * H[8] - H[5] * H[7]) -
    H[1] * (H[3] * H[8] - H[5] * H[6]) +
    H[2] * (H[3] * H[7] - H[4] * H[6]);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-8) {
    Hmat.delete();
    srcMat.delete();
    dstMat.delete();
    mask.delete();
    confidence = 0;
    lastH = null;
    return { ok: false, H: null, inlierMask: [], confidence: 0, inliers: 0 };
  }

  let inliers = 0;
  let reprojSum = 0;
  const inlierMask = new Array(trackList.length).fill(false);
  for (let i = 0; i < n; i++) {
    if (!mask.data[i]) continue;
    inliers++;
    const x0 = src[i * 2];
    const y0 = src[i * 2 + 1];
    const pred = applyH(H, x0, y0);
    reprojSum += Math.hypot(pred.x - dst[i * 2], pred.y - dst[i * 2 + 1]);
    const ti = trackList.indexOf(indexMap[i]);
    if (ti >= 0) inlierMask[ti] = true;
  }

  Hmat.delete();
  srcMat.delete();
  dstMat.delete();
  mask.delete();

  const above = trackList.filter((tr, i) => inlierMask[i] && tr.y < floorRoi.y0).length;
  const below = trackList.filter((tr, i) => inlierMask[i] && tr.y >= floorRoi.y0).length;
  if (below < 4 || (above > below * 2 && below < 8)) {
    confidence = 0;
    lastH = null;
    return { ok: false, H: null, inlierMask, confidence: 0, inliers };
  }

  const meanReproj = inliers ? reprojSum / inliers : 99;
  let conf = 0;
  conf += Math.min(0.35, inliers / n);
  conf += Math.min(0.25, inliers / 40);
  conf += meanReproj < 2 ? 0.2 : meanReproj < 4 ? 0.1 : 0;
  confidence = Math.max(0, Math.min(1, conf));
  inliersCount = inliers;
  lastH = H;
  return {
    ok: confidence >= 0.35,
    H,
    inlierMask,
    confidence,
    inliers,
    meanReproj,
  };
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  if (msg.type === "boot") {
    await boot(msg.opencvJsUrl, msg.wasmUrl);
    return;
  }
  if (msg.type === "reset") {
    resetVision();
    self.postMessage({ type: "resetOk", id: msg.id });
    return;
  }
  if (msg.type === "process") {
    if (!ready) {
      self.postMessage({
        type: "processResult",
        id: msg.id,
        error: "OpenCV worker not ready",
      });
      return;
    }
    try {
      // Avoid ImageData constructor — missing in some Android worker contexts.
      const data = new Uint8ClampedArray(msg.buffer);
      const imageData = {
        data,
        width: msg.width,
        height: msg.height,
      };
      const trackRes = trackFrame(imageData, msg.t, msg.opts || {});
      const Hres = estimateH(trackRes.tracks, msg.floorRoi || {});
      // Clone H to a plain array for structured clone reliability.
      if (Hres && Hres.H) {
        Hres.H = Array.from(Hres.H);
      }
      self.postMessage({
        type: "processResult",
        id: msg.id,
        tracks: trackRes.tracks,
        detected: trackRes.detected,
        Hres,
        confidence,
        inliers: inliersCount,
      });
    } catch (e) {
      self.postMessage({
        type: "processResult",
        id: msg.id,
        error: String(e && e.message ? e.message : e),
      });
    }
  }
};
