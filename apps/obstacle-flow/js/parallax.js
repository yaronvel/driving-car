import { applyH } from "./homography.js";

/**
 * Plane + parallax classification of tracked features.
 */
export function classifyTracks(tracks, H, inlierMask, opts = {}) {
  const labels = new Array(tracks.length).fill("uncertain");
  if (!H) {
    return { labels, threshold: 0, residuals: [], obstacleCount: 0, floorCount: 0 };
  }

  const residuals = [];
  for (let i = 0; i < tracks.length; i += 1) {
    const tr = tracks[i];
    if (tr.prevX == null) {
      residuals.push(null);
      continue;
    }
    const pred = applyH(H, tr.prevX, tr.prevY);
    tr.predX = pred.x;
    tr.predY = pred.y;
    const r = Math.hypot(tr.x - pred.x, tr.y - pred.y);
    residuals.push(r);
    tr.residual = r;
  }

  // MAD from putative floor inliers (or all residuals if mask weak).
  const base = [];
  for (let i = 0; i < residuals.length; i += 1) {
    if (residuals[i] == null) continue;
    if (inlierMask?.[i] || !inlierMask) base.push(residuals[i]);
  }
  base.sort((a, b) => a - b);
  const med = base.length ? base[Math.floor(base.length / 2)] : 2;
  const absDev = base.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = absDev.length ? absDev[Math.floor(absDev.length / 2)] : 1;
  const threshold = Math.max(opts.minPx ?? 2.5, med + 2.5 * 1.4826 * mad);

  let floorCount = 0;
  let obstacleCount = 0;
  for (let i = 0; i < tracks.length; i += 1) {
    const r = residuals[i];
    if (r == null) {
      labels[i] = "uncertain";
      continue;
    }
    // Temporal consistency: require age or residual history
    const tr = tracks[i];
    tr.obstScore = (tr.obstScore || 0) * 0.7;
    if (r > threshold) tr.obstScore += 0.3;
    else tr.obstScore -= 0.15;
    tr.obstScore = Math.max(0, Math.min(1, tr.obstScore));

    if (r <= threshold * 0.85 || inlierMask?.[i]) {
      labels[i] = "floor";
      floorCount += 1;
    } else if (tr.obstScore > 0.55 && tr.age >= 2) {
      labels[i] = "obstacle";
      obstacleCount += 1;
    } else {
      labels[i] = "uncertain";
    }
    tr.label = labels[i];
  }

  return { labels, threshold, residuals, obstacleCount, floorCount };
}

/** Mean flow magnitude — proxy for translation vs near-stationary. */
export function meanFlow(tracks) {
  if (!tracks.length) return 0;
  let s = 0;
  let n = 0;
  for (const tr of tracks) {
    if (tr.prevX == null) continue;
    s += Math.hypot(tr.x - tr.prevX, tr.y - tr.prevY);
    n += 1;
  }
  return n ? s / n : 0;
}
