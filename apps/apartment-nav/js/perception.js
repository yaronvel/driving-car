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
 * Decision policy:
 * - Commands only S/F/L/R (never B)
 * - Forward by default when center is clear
 * - Turn toward more open side when blocked/asymmetric
 * - Turns request a compass target (12–25°) instead of continuous spin
 */
export function decideNavigation(metrics) {
  const diff = metrics.leftClear - metrics.rightClear;
  const absDiff = Math.abs(diff);

  if (metrics.centerClear < 0.33) {
    // Stronger block → larger correction (still within 12–25°).
    const targetDegrees = metrics.centerClear < 0.2 ? 25 : 18;
    if (metrics.leftClear > metrics.rightClear) {
      return {
        cmd: "L",
        turn: 0,
        targetDegrees,
        state: "turn-left-blocked",
        detail: `front blocked, left clearer (~${targetDegrees}°)`,
        speak: `front blocked, planning left turn of ${targetDegrees} degrees`,
      };
    }
    return {
      cmd: "R",
      turn: 0,
      targetDegrees,
      state: "turn-right-blocked",
      detail: `front blocked, right clearer (~${targetDegrees}°)`,
      speak: `front blocked, planning right turn of ${targetDegrees} degrees`,
    };
  }

  if (absDiff > 0.16) {
    const targetDegrees = absDiff > 0.28 ? 18 : 12;
    if (diff > 0) {
      return {
        cmd: "L",
        turn: 0,
        targetDegrees,
        state: "left-corridor",
        detail: `more space left (~${targetDegrees}°)`,
        speak: `more space left, planning left turn of ${targetDegrees} degrees`,
      };
    }
    return {
      cmd: "R",
      turn: 0,
      targetDegrees,
      state: "right-corridor",
      detail: `more space right (~${targetDegrees}°)`,
      speak: `more space right, planning right turn of ${targetDegrees} degrees`,
    };
  }

  return {
    cmd: "F",
    turn: 0,
    targetDegrees: 0,
    state: "forward",
    detail: "center is clear",
    speak: "road ahead looks clear, creeping forward",
  };
}
