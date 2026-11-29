/**
 * Phase 1 camera-only free-space and wall cue estimation.
 * Lightweight heuristics tuned for phone browser runtime.
 */

function luma(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function analyzeBand(imageData, width, height, xStart, xEnd, yStart, yEnd) {
  const data = imageData.data;
  let total = 0;
  let obstacle = 0;
  let edgey = 0;
  let bright = 0;

  for (let y = yStart + 1; y < yEnd; y += 1) {
    for (let x = xStart; x < xEnd; x += 1) {
      const i = (y * width + x) * 4;
      const iPrev = ((y - 1) * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const yp = luma(r, g, b);
      const yPrev = luma(data[iPrev], data[iPrev + 1], data[iPrev + 2]);
      const dy = Math.abs(yp - yPrev);

      total += 1;
      if (yp > 110) bright += 1;
      if (yp < 55 || dy > 42) obstacle += 1;
      if (dy > 30) edgey += 1;
    }
  }

  if (!total) {
    return { clear: 0, obstacleRatio: 1, edgeRatio: 1, brightRatio: 0 };
  }
  const obstacleRatio = obstacle / total;
  const edgeRatio = edgey / total;
  const brightRatio = bright / total;
  // "clear" means likely drivable / less clutter.
  const clear = Math.max(0, Math.min(1, 1 - obstacleRatio * 0.75 - edgeRatio * 0.25));
  return { clear, obstacleRatio, edgeRatio, brightRatio };
}

export function estimateFreeSpace(sample) {
  const { imageData, width, height } = sample;
  const yStart = Math.floor(height * 0.45);
  const yEnd = Math.floor(height * 0.96);
  const third = Math.floor(width / 3);

  const left = analyzeBand(imageData, width, height, 0, third, yStart, yEnd);
  const center = analyzeBand(
    imageData,
    width,
    height,
    third,
    Math.floor(2 * third),
    yStart,
    yEnd
  );
  const right = analyzeBand(imageData, width, height, Math.floor(2 * third), width, yStart, yEnd);

  return {
    leftClear: left.clear,
    centerClear: center.clear,
    rightClear: right.clear,
    leftObs: left.obstacleRatio,
    centerObs: center.obstacleRatio,
    rightObs: right.obstacleRatio,
    yStartRatio: yStart / height,
  };
}

/**
 * Gradual steering decision:
 * - Prefer F:turn arcs (never spin L/R at full speed for normal avoidance)
 * - Commands only F/S with mild turns, or soft L/R only when severely blocked
 * - Never logical reverse (B)
 */
export function decideNavigation(metrics) {
  const diff = metrics.leftClear - metrics.rightClear;
  const absDiff = Math.abs(diff);
  const preferLeft = diff > 0;

  // Severe front block: still prefer a soft arc if possible; only then soft pivot.
  if (metrics.centerClear < 0.22) {
    const turn = preferLeft ? -55 : 55;
    const side = preferLeft ? "left" : "right";
    return {
      cmd: "F",
      turn,
      state: `soft-arc-${side}-blocked`,
      detail: `front tightly blocked, soft ${side} arc ${Math.abs(turn)}`,
      speak: `obstacle ahead, gently turning ${side}`,
    };
  }

  // Moderate front block → gentle arc toward clearer side.
  if (metrics.centerClear < 0.38) {
    const turn = preferLeft ? -35 : 35;
    const side = preferLeft ? "left" : "right";
    return {
      cmd: "F",
      turn,
      state: `arc-${side}-blocked`,
      detail: `front blocked, gradual ${side} ${Math.abs(turn)}`,
      speak: `obstacle ahead, turning ${side} slowly`,
    };
  }

  // Corridor bias → very mild arc.
  if (absDiff > 0.14) {
    const magnitude = Math.min(28, Math.max(14, Math.round(absDiff * 90)));
    const turn = preferLeft ? -magnitude : magnitude;
    const side = preferLeft ? "left" : "right";
    return {
      cmd: "F",
      turn,
      state: `arc-${side}`,
      detail: `more space ${side}, mild turn ${magnitude}`,
      speak: `more space ${side}, turning slowly`,
    };
  }

  return {
    cmd: "F",
    turn: 0,
    state: "forward",
    detail: "center is clear",
    speak: "moving forward",
  };
}
