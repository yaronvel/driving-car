import { safeDelete, termCriteriaType } from "./opencvLoader.js?v=1.1.5";

/**
 * Grid-distributed Shi-Tomasi + sparse LK optical flow with track IDs.
 */
export class FlowTracker {
  constructor(cv) {
    this.cv = cv;
    this.tracks = []; // { id, x, y, age, history: [{x,y,t}], status }
    this.nextId = 1;
    this.prevGray = null;
    this.prevPts = null;
    this.gray = null;
    this._fbEnabled = true;
  }

  reset() {
    safeDelete(this.prevGray);
    safeDelete(this.gray);
    safeDelete(this.prevPts);
    this.prevGray = null;
    this.gray = null;
    this.prevPts = null;
    this.tracks = [];
  }

  /**
   * @param {ImageData} imageData RGBA
   * @param {number} t timestamp ms
   * @param {object} opts { maxFeatures, lkWin, lkMaxLevel, lkIters, enableFbCheck, floorMask?: {y0,y1} }
   */
  process(imageData, t, opts) {
    const cv = this.cv;
    const w = imageData.width;
    const h = imageData.height;
    const maxFeat = opts.maxFeatures || 120;
    this._fbEnabled = opts.enableFbCheck !== false;

    const rgba = cv.matFromImageData(imageData);
    if (!this.gray) this.gray = new cv.Mat();
    cv.cvtColor(rgba, this.gray, cv.COLOR_RGBA2GRAY);
    rgba.delete();

    if (!this.prevGray) {
      this.prevGray = this.gray.clone();
      this._detect(maxFeat, opts.floorPriorityY0, opts.floorPriorityY1, w, h);
      this._syncPrevPts();
      return { tracks: this.tracks, detected: this.tracks.length };
    }

    if (!this.prevPts || this.prevPts.rows < 1) {
      this._detect(maxFeat, opts.floorPriorityY0, opts.floorPriorityY1, w, h);
      this._syncPrevPts();
      this.prevGray.delete();
      this.prevGray = this.gray.clone();
      return { tracks: this.tracks, detected: this.tracks.length };
    }

    const nextPts = new cv.Mat();
    const status = new cv.Mat();
    const err = new cv.Mat();
    const win = new cv.Size(opts.lkWin || 15, opts.lkWin || 15);
    const criteria = new cv.TermCriteria(
      termCriteriaType(cv),
      opts.lkIters || 15,
      0.03
    );

    cv.calcOpticalFlowPyrLK(
      this.prevGray,
      this.gray,
      this.prevPts,
      nextPts,
      status,
      err,
      win,
      opts.lkMaxLevel ?? 2,
      criteria
    );

    let fbStatus = null;
    let fbBack = null;
    if (this._fbEnabled && this.tracks.length <= 90) {
      fbBack = new cv.Mat();
      fbStatus = new cv.Mat();
      const fbErr = new cv.Mat();
      cv.calcOpticalFlowPyrLK(
        this.gray,
        this.prevGray,
        nextPts,
        fbBack,
        fbStatus,
        fbErr,
        win,
        opts.lkMaxLevel ?? 2,
        criteria
      );
      fbErr.delete();
    }

    const surviving = [];
    const n = this.prevPts.rows;
    for (let i = 0; i < n; i += 1) {
      const st = status.data[i];
      const e = err.data32F ? err.data32F[i] : err.data[i];
      const x0 = this.prevPts.data32F[i * 2];
      const y0 = this.prevPts.data32F[i * 2 + 1];
      const x1 = nextPts.data32F[i * 2];
      const y1 = nextPts.data32F[i * 2 + 1];
      if (!st) continue;
      if (e > 12) continue;
      if (x1 < 2 || y1 < 2 || x1 > w - 3 || y1 > h - 3) continue;
      if (fbBack && fbStatus) {
        if (!fbStatus.data[i]) continue;
        const bx = fbBack.data32F[i * 2];
        const by = fbBack.data32F[i * 2 + 1];
        const fb = Math.hypot(bx - x0, by - y0);
        if (fb > 3.5) continue;
      }
      const tr = this.tracks[i] || {
        id: this.nextId++,
        age: 0,
        history: [],
      };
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

    this.tracks = surviving;
    // Replenish
    if (this.tracks.length < maxFeat * 0.55) {
      this._detect(maxFeat, opts.floorPriorityY0, opts.floorPriorityY1, w, h, true);
    }

    this._syncPrevPts();
    this.prevGray.delete();
    this.prevGray = this.gray.clone();

    return { tracks: this.tracks, detected: this.tracks.length };
  }

  _syncPrevPts() {
    const cv = this.cv;
    safeDelete(this.prevPts);
    if (!this.tracks.length) {
      this.prevPts = new cv.Mat(0, 1, cv.CV_32FC2);
      return;
    }
    const arr = [];
    for (const tr of this.tracks) {
      arr.push(tr.x, tr.y);
    }
    this.prevPts = cv.matFromArray(this.tracks.length, 1, cv.CV_32FC2, arr);
  }

  /**
   * Detect corners on a spatial grid so one textured object cannot monopolize budget.
   */
  _detect(maxFeat, floorY0, floorY1, w, h, append = false) {
    const cv = this.cv;
    const gridCols = 6;
    const gridRows = 4;
    const perCell = Math.max(2, Math.floor(maxFeat / (gridCols * gridRows)));
    const existing = append ? this.tracks.slice() : [];
    const occupied = existing.map((t) => ({ x: t.x, y: t.y }));

    const cellW = w / gridCols;
    const cellH = h / gridRows;
    const newTracks = [];

    for (let gy = 0; gy < gridRows; gy += 1) {
      for (let gx = 0; gx < gridCols; gx += 1) {
        const x0 = Math.floor(gx * cellW);
        const y0 = Math.floor(gy * cellH);
        const x1 = Math.floor((gx + 1) * cellW);
        const y1 = Math.floor((gy + 1) * cellH);
        const roi = this.gray.roi(new cv.Rect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)));
        const corners = new cv.Mat();
        // Prefer bottom cells slightly for floor init (more features allowed).
        const inFloorBand =
          floorY0 != null && y1 > floorY0 && y0 < (floorY1 ?? h);
        const budget = inFloorBand ? perCell + 2 : perCell;
        const mask = new cv.Mat();
        cv.goodFeaturesToTrack(roi, corners, budget, 0.01, 6, mask, 3, false, 0.04);
        for (let i = 0; i < corners.rows; i += 1) {
          const x = corners.data32F[i * 2] + x0;
          const y = corners.data32F[i * 2 + 1] + y0;
          if (occupied.some((p) => Math.hypot(p.x - x, p.y - y) < 6)) continue;
          occupied.push({ x, y });
          newTracks.push({
            id: this.nextId++,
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

    this.tracks = append ? existing.concat(newTracks) : newTracks;
    if (this.tracks.length > maxFeat) {
      // Keep a mix: prefer older tracks + lower-image points.
      this.tracks.sort((a, b) => (b.age || 0) - (a.age || 0) || b.y - a.y);
      this.tracks = this.tracks.slice(0, maxFeat);
    }
  }
}
