import { estimateSectorTtc } from "./ttc.js";
import { robotCenterColumn, corridorHalfWidthPx } from "./geometry.js";

export function analyzeSectors(tracks, labels, Hconf, width, height, calib, opts = {}) {
  const n = opts.sectors || 10;
  const turning = Boolean(opts.turning);
  const translating = Boolean(opts.translating);
  const sectors = [];

  const centerCol = robotCenterColumn(calib, width);
  const halfCorr = corridorHalfWidthPx(calib, width, 50);

  for (let i = 0; i < n; i += 1) {
    const x0 = (i / n) * width;
    const x1 = ((i + 1) / n) * width;
    let total = 0;
    let floor = 0;
    let obst = 0;
    let uncertain = 0;
    for (let ti = 0; ti < tracks.length; ti += 1) {
      const tr = tracks[ti];
      if (tr.x < x0 || tr.x >= x1) continue;
      total += 1;
      if (labels[ti] === "floor") floor += 1;
      else if (labels[ti] === "obstacle") obst += 1;
      else uncertain += 1;
    }

    // TTC needs translation. At speed 0, expansion cannot say how close a wall is.
    let ttc = null;
    if (!turning && translating) {
      ttc = estimateSectorTtc(tracks, labels, i, n, width);
    }

    let state = "UNKNOWN";
    const confFloor = total ? floor / total : 0;
    const confObst = total ? obst / total : 0;

    if (total < 2 || Hconf < 0.35) {
      state = "UNKNOWN";
    } else if (obst >= 2 || confObst >= 0.35 || (ttc != null && ttc < 1.2)) {
      // Appearance residuals can still mark BLOCKED while parked; TTC cannot.
      state = "BLOCKED";
    } else if (!translating) {
      state = "UNKNOWN";
    } else if (floor >= 2 && confFloor >= 0.4 && confObst < 0.2) {
      state = "CLEAR";
    } else {
      state = "UNKNOWN";
    }

    const mid = (x0 + x1) / 2;
    const inCorridor = Math.abs(mid - centerCol) <= halfCorr + (x1 - x0) * 0.5;

    sectors.push({
      index: i,
      x0,
      x1,
      total,
      floor,
      obst,
      uncertain,
      confFloor,
      confObst,
      ttc,
      state,
      inCorridor,
    });
  }

  return { sectors, centerCol, halfCorr };
}

export function suggestDirection(sectorResult, opts = {}) {
  const translating = Boolean(opts.translating);
  const { sectors } = sectorResult;
  if (!sectors.length) return { cmd: "S", reason: "No sectors", side: "none" };

  const corridor = sectors.filter((s) => s.inCorridor);
  const corridorBlocked = corridor.some((s) => s.state === "BLOCKED");
  const corridorClear = corridor.length && corridor.every((s) => s.state === "CLEAR");
  const corridorUnknown = corridor.some((s) => s.state === "UNKNOWN");

  if (corridorClear && !corridorBlocked) {
    return { cmd: "F", reason: "Corridor clear", side: "center" };
  }

  const score = (s) =>
    (s.state === "CLEAR" ? 2 : s.state === "BLOCKED" ? -2 : 0) + s.confFloor - s.confObst;

  const mid = (sectors.length - 1) / 2;
  let leftScore = 0;
  let rightScore = 0;
  for (const s of sectors) {
    if (s.index < mid - 0.1) leftScore += score(s);
    else if (s.index > mid + 0.1) rightScore += score(s);
  }

  // Confirmed block: always turn (tie → left). Never sit on S.
  if (corridorBlocked) {
    if (rightScore > leftScore + 0.5) {
      return { cmd: "R", reason: "Obstacle — more open on the right", side: "right" };
    }
    return { cmd: "L", reason: "Obstacle — more open on the left", side: "left" };
  }

  if (corridorUnknown) {
    if (!translating) {
      return {
        cmd: "F",
        reason: "Stationary — creeping forward to measure obstacle distance",
        side: "center",
      };
    }
    if (leftScore > rightScore + 0.5) {
      return { cmd: "L", reason: "Uncertain — more open on the left", side: "left" };
    }
    if (rightScore > leftScore + 0.5) {
      return { cmd: "R", reason: "Uncertain — more open on the right", side: "right" };
    }
    return { cmd: "S", reason: "Uncertain while moving — stop", side: "none" };
  }

  return { cmd: "S", reason: "Vision unreliable", side: "none" };
}
