/**
 * Reactive follow-me for a shaky car.
 * - Forward / left / right only (never reverse).
 * - Every frame re-aims from current vision (no odometry assumption).
 * - After a body was seen once, lost target → slow in-place right spin (360 search).
 */

export function decideFollow(person, settings, memory = {}) {
  const dead = (settings.deadzone ?? 12) / 100;
  const seen = Boolean(memory.seenBodyOnce);

  if (!person) {
    if (seen) {
      return {
        cmd: "R",
        turn: 0,
        state: "search-spin",
        detail: "lost body — slow right spin until seen again",
        speak: "right",
      };
    }
    return {
      cmd: "S",
      turn: 0,
      state: "searching",
      detail: "no body yet",
      speak: "",
    };
  }

  const parts = person.parts || "body";
  const pts = person.pointCount || 0;
  const error = person.cx - 0.5;
  const absErr = Math.abs(error);

  // Very close (often legs-only): don't charge forward; pivot to face target.
  if (person.heightRatio >= settings.tooClose) {
    if (absErr > dead) {
      const side = error > 0 ? "right" : "left";
      return {
        cmd: error > 0 ? "R" : "L",
        turn: 0,
        state: `close-pivot-${side}`,
        detail: `${parts} close (${pct(person.heightRatio)}), pivot ${side}`,
        speak: side,
      };
    }
    return {
      cmd: "S",
      turn: 0,
      state: "too-close",
      detail: `${parts} centered and close (${pct(person.heightRatio)})`,
      speak: "",
    };
  }

  // Reactive aim: always steer from this frame's body/legs position.
  // Weak/partial detections still count — creep toward them.
  if (absErr <= dead) {
    return {
      cmd: "F",
      turn: 0,
      state: "forward",
      detail: `${parts}, ${pts} pts, re-aim straight, size ${pct(person.heightRatio)}`,
      speak: "forward",
    };
  }

  const magnitude = Math.min(
    settings.maxTurn,
    Math.max(12, Math.round((absErr / 0.5) * settings.maxTurn))
  );
  const turn = error > 0 ? magnitude : -magnitude;
  const side = turn > 0 ? "right" : "left";

  // Off-center: arc forward toward the visible part (legs OK).
  // If nearly off-frame, prefer in-place pivot then re-check next frame.
  if (absErr > 0.35) {
    return {
      cmd: error > 0 ? "R" : "L",
      turn: 0,
      state: `pivot-${side}`,
      detail: `${parts} far ${side} — pivot, then re-check`,
      speak: side,
    };
  }

  return {
    cmd: "F",
    turn,
    state: `arc-${side}`,
    detail: `${parts}: forward + ${side} ${magnitude}, size ${pct(person.heightRatio)}`,
    speak: side,
  };
}

function pct(ratio) {
  return `${Math.round(ratio * 100)}%`;
}
