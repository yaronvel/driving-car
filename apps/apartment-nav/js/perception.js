/**
 * Phase 1 camera-only free-space / wall cue estimation.
 *
 * Approach:
 * 1) Learn a local "floor" color from the bottom-center region.
 * 2) For each image column, measure how far upward from the bottom
 *    pixels still look like floor (free-space height).
 * 3) Aggregate left / center / right clearances for steering.
 */

function luma(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function sampleFloorPrototype(imageData, width, height) {
  const data = imageData.data;
  const x0 = Math.floor(width * 0.35);
  const x1 = Math.floor(width * 0.65);
  const y0 = Math.floor(height * 0.78);
  const y1 = Math.floor(height * 0.96);

  let n = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumY = 0;

  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * width + x) * 4;
      sumR += data[i];
      sumG += data[i + 1];
      sumB += data[i + 2];
      sumY += luma(data[i], data[i + 1], data[i + 2]);
      n += 1;
    }
  }

  if (!n) {
    return { r: 120, g: 120, b: 120, y: 120, tol: 42 };
  }

  const r = sumR / n;
  const g = sumG / n;
  const b = sumB / n;
  const y = sumY / n;

  // Tolerance scales a bit with brightness noise.
  const tol = Math.max(28, Math.min(58, 0.28 * y + 18));
  return { r, g, b, y, tol };
}

function isFloorLike(r, g, b, proto) {
  const y = luma(r, g, b);
  const dr = r - proto.r;
  const dg = g - proto.g;
  const db = b - proto.b;
  const dy = y - proto.y;
  const dist = Math.sqrt(dr * dr + dg * dg + db * db + dy * dy * 0.35);
  return dist <= proto.tol;
}

/**
 * Returns free-space metrics + a coarse mask for overlay.
 * mask[y * width + x] = 1 free, 0 obstacle (sampled resolution).
 */
export function estimateFreeSpace(sample) {
  const { imageData, width, height } = sample;
  const data = imageData.data;
  const proto = sampleFloorPrototype(imageData, width, height);

  const mask = new Uint8Array(width * height);
  const freeHeight = new Float32Array(width);

  // Scan each column from bottom upward while pixels look like floor.
  for (let x = 0; x < width; x += 1) {
    let free = 0;
    for (let y = height - 1; y >= Math.floor(height * 0.2); y -= 1) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const floorLike = isFloorLike(r, g, b, proto);

      // Also treat strong vertical edges as wall/obstacle starts.
      let edgeHit = false;
      if (y > 0) {
        const iUp = ((y - 1) * width + x) * 4;
        const dy = Math.abs(
          luma(r, g, b) - luma(data[iUp], data[iUp + 1], data[iUp + 2])
        );
        edgeHit = dy > 48;
      }

      if (floorLike && !edgeHit) {
        mask[y * width + x] = 1;
        free += 1;
      } else {
        // Once we leave floor, stop this column (wall/obstacle surface).
        break;
      }
    }
    freeHeight[x] = free / height;
  }

  const third = Math.floor(width / 3);
  const avg = (x0, x1) => {
    let s = 0;
    let n = 0;
    for (let x = x0; x < x1; x += 1) {
      s += freeHeight[x];
      n += 1;
    }
    return n ? s / n : 0;
  };

  const leftClear = avg(0, third);
  const centerClear = avg(third, Math.floor(2 * third));
  const rightClear = avg(Math.floor(2 * third), width);

  // Near-field focus: walls close to car reduce freeHeight strongly.
  // Normalize relatively so lighting differences hurt less.
  const maxClear = Math.max(leftClear, centerClear, rightClear, 0.001);
  const leftRel = leftClear / maxClear;
  const centerRel = centerClear / maxClear;
  const rightRel = rightClear / maxClear;

  return {
    leftClear,
    centerClear,
    rightClear,
    leftRel,
    centerRel,
    rightRel,
    leftObs: 1 - leftClear,
    centerObs: 1 - centerClear,
    rightObs: 1 - rightClear,
    proto,
    mask,
    width,
    height,
  };
}

/**
 * Gradual steering from free-space columns.
 * Commands only F/S (with turn) — never logical reverse.
 */
export function decideNavigation(metrics) {
  const left = metrics.leftRel;
  const center = metrics.centerRel;
  const right = metrics.rightRel;
  const absClear = metrics.centerClear;

  // Absolute near-block: almost no free floor in center.
  if (absClear < 0.08) {
    const preferLeft = left >= right;
    const turn = preferLeft ? -50 : 50;
    const side = preferLeft ? "left" : "right";
    return {
      cmd: "F",
      turn,
      state: `blocked-${side}`,
      detail: `wall/obstacle close ahead, soft ${side}`,
      speak: `wall ahead, gently turning ${side}`,
    };
  }

  // Relative: center much worse than sides → avoid.
  if (center < 0.72 || absClear < 0.16) {
    const preferLeft = left >= right;
    const turn = preferLeft ? -38 : 38;
    const side = preferLeft ? "left" : "right";
    return {
      cmd: "F",
      turn,
      state: `avoid-${side}`,
      detail: `front tight, open ${side}`,
      speak: `obstacle ahead, turning ${side} slowly`,
    };
  }

  // Side-wall hugging / corridor bias.
  const sideDiff = left - right;
  if (Math.abs(sideDiff) > 0.18) {
    const preferLeft = sideDiff > 0;
    const magnitude = Math.min(30, Math.max(12, Math.round(Math.abs(sideDiff) * 70)));
    const turn = preferLeft ? -magnitude : magnitude;
    const side = preferLeft ? "left" : "right";
    return {
      cmd: "F",
      turn,
      state: `bias-${side}`,
      detail: `more free space ${side}`,
      speak: `more space ${side}, turning slowly`,
    };
  }

  // Wall close on one side while center OK → nudge away.
  if (metrics.leftClear < 0.1 && metrics.rightClear > metrics.leftClear + 0.05) {
    return {
      cmd: "F",
      turn: 22,
      state: "away-left-wall",
      detail: "left wall close",
      speak: "left wall close, easing right",
    };
  }
  if (metrics.rightClear < 0.1 && metrics.leftClear > metrics.rightClear + 0.05) {
    return {
      cmd: "F",
      turn: -22,
      state: "away-right-wall",
      detail: "right wall close",
      speak: "right wall close, easing left",
    };
  }

  return {
    cmd: "F",
    turn: 0,
    state: "forward",
    detail: "path clear",
    speak: "moving forward",
  };
}
