import { safeDelete } from "./opencvLoader.js";

/**
 * Estimate ground-plane homography prioritizing lower-image floor candidates.
 */
export class FloorHomography {
  constructor(cv) {
    this.cv = cv;
    this.lastH = null; // Float64Array[9] row-major
    this.confidence = 0;
    this.inliers = 0;
    this.inlierRatio = 0;
    this.meanReproj = 0;
    this.reason = "init";
  }

  reset() {
    this.lastH = null;
    this.confidence = 0;
    this.inliers = 0;
    this.inlierRatio = 0;
    this.reason = "reset";
  }

  /**
   * @param {Array} tracks with prevX,prevY,x,y
   * @param {{y0:number,y1:number,width:number,height:number}} floorRoi
   */
  estimate(tracks, floorRoi) {
    const cv = this.cv;
    const candidates = [];
    for (const tr of tracks) {
      if (tr.prevX == null) continue;
      const inFloor =
        tr.prevY >= floorRoi.y0 &&
        tr.prevY <= floorRoi.y1 &&
        tr.y >= floorRoi.y0 - 8;
      // Soft priority: include some mid-image only if already have floor seeds.
      candidates.push({ tr, inFloor, w: inFloor ? 3 : 1 });
    }

    const floorFirst = candidates.filter((c) => c.inFloor);
    const pool = floorFirst.length >= 8 ? floorFirst : candidates;
    if (pool.length < 8) {
      this.confidence = 0;
      this.reason = "Few floor points";
      this.lastH = null;
      return { ok: false, H: null, inlierMask: [] };
    }

    // Weight by sampling floor points more: duplicate floor entries in arrays.
    const src = [];
    const dst = [];
    const indexMap = [];
    for (const c of pool) {
      const reps = c.inFloor ? 2 : 1;
      for (let r = 0; r < reps; r += 1) {
        src.push(c.tr.prevX, c.tr.prevY);
        dst.push(c.tr.x, c.tr.y);
        indexMap.push(c.tr);
      }
    }
    const n = src.length / 2;
    if (n < 8) {
      this.confidence = 0;
      this.reason = "Few matches";
      return { ok: false, H: null, inlierMask: [] };
    }

    const srcMat = cv.matFromArray(n, 1, cv.CV_32FC2, src);
    const dstMat = cv.matFromArray(n, 1, cv.CV_32FC2, dst);
    const mask = new cv.Mat();
    let Hmat = null;
    try {
      const method = typeof cv.RANSAC === "number" ? cv.RANSAC : 8;
      Hmat = cv.findHomography(srcMat, dstMat, method, 3.0, mask);
    } catch (e) {
      srcMat.delete();
      dstMat.delete();
      mask.delete();
      this.confidence = 0;
      this.reason = "findHomography failed";
      return { ok: false, H: null, inlierMask: [] };
    }

    if (!Hmat || Hmat.empty() || Hmat.rows !== 3) {
      safeDelete(Hmat);
      srcMat.delete();
      dstMat.delete();
      mask.delete();
      this.confidence = 0;
      this.reason = "H empty";
      this.lastH = null;
      return { ok: false, H: null, inlierMask: [] };
    }

    const H = new Float64Array(9);
    try {
      for (let r = 0; r < 3; r += 1) {
        for (let c = 0; c < 3; c += 1) {
          H[r * 3 + c] = Hmat.doubleAt(r, c);
        }
      }
    } catch {
      const srcH = Hmat.data64F || Hmat.data32F;
      for (let i = 0; i < 9; i += 1) H[i] = srcH[i];
    }

    // Degeneracy: near-zero determinant / extreme scale.
    const det = H[0] * (H[4] * H[8] - H[5] * H[7]) - H[1] * (H[3] * H[8] - H[5] * H[6]) + H[2] * (H[3] * H[7] - H[4] * H[6]);
    if (!Number.isFinite(det) || Math.abs(det) < 1e-8) {
      Hmat.delete();
      srcMat.delete();
      dstMat.delete();
      mask.delete();
      this.confidence = 0;
      this.reason = "H degenerate";
      this.lastH = null;
      return { ok: false, H: null, inlierMask: [] };
    }

    let inliers = 0;
    let reprojSum = 0;
    const inlierMask = new Array(tracks.length).fill(false);
    const floorInlierYs = [];
    for (let i = 0; i < n; i += 1) {
      const m = mask.data[i];
      if (!m) continue;
      inliers += 1;
      const x0 = src[i * 2];
      const y0 = src[i * 2 + 1];
      const pred = applyH(H, x0, y0);
      const dx = pred.x - dst[i * 2];
      const dy = pred.y - dst[i * 2 + 1];
      reprojSum += Math.hypot(dx, dy);
      const tr = indexMap[i];
      const ti = tracks.indexOf(tr);
      if (ti >= 0) inlierMask[ti] = true;
      if (y0 >= floorRoi.y0) floorInlierYs.push(y0);
    }

    Hmat.delete();
    srcMat.delete();
    dstMat.delete();
    mask.delete();

    this.inliers = inliers;
    this.inlierRatio = inliers / n;
    this.meanReproj = inliers ? reprojSum / inliers : 99;

    // Spatial spread of floor inliers (avoid tiny cluster / wall strip).
    let spread = 0;
    if (floorInlierYs.length >= 4) {
      const xs = [];
      for (let i = 0; i < tracks.length; i += 1) {
        if (inlierMask[i] && tracks[i].y >= floorRoi.y0) xs.push(tracks[i].x);
      }
      if (xs.length >= 4) {
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        spread = (maxX - minX) / Math.max(1, floorRoi.x1 - floorRoi.x0 || floorRoi.width || 1);
      }
    }

    // Wall-dominant rejection: if most inliers are above horizon band, reject.
    const above = tracks.filter((tr, i) => inlierMask[i] && tr.y < floorRoi.y0).length;
    const below = tracks.filter((tr, i) => inlierMask[i] && tr.y >= floorRoi.y0).length;
    if (below < 4 || (above > below * 2 && below < 8)) {
      this.confidence = 0;
      this.reason = "Wall-dominant / little floor";
      this.lastH = null;
      return { ok: false, H: null, inlierMask };
    }

    let conf = 0;
    conf += Math.min(0.35, this.inlierRatio);
    conf += Math.min(0.25, inliers / 40);
    conf += Math.min(0.2, spread);
    conf += this.meanReproj < 2 ? 0.2 : this.meanReproj < 4 ? 0.1 : 0;
    this.confidence = Math.max(0, Math.min(1, conf));
    this.lastH = H;
    this.reason = this.confidence >= 0.35 ? "ok" : "Low confidence";
    return {
      ok: this.confidence >= 0.35,
      H,
      inlierMask,
      confidence: this.confidence,
      inliers,
      meanReproj: this.meanReproj,
    };
  }
}

export function applyH(H, x, y) {
  const X = H[0] * x + H[1] * y + H[2];
  const Y = H[3] * x + H[4] * y + H[5];
  const Z = H[6] * x + H[7] * y + H[8];
  if (Math.abs(Z) < 1e-9) return { x, y };
  return { x: X / Z, y: Y / Z };
}
