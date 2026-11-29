/**
 * Reactive follow-me for a shaky car.
 * - Forward / left / right only (never reverse).
 * - Re-aim from current vision every time a body is seen.
 * - After a body was seen once, lost target → in-place right spin search.
 */

export function decideFollow(person, settings, memory = {}) {
  const dead = (settings.deadzone ?? 12) / 100;
  const seen = Boolean(memory.seenBodyOnce);
  const lost = Boolean(memory.lost);

  if (!person) {
    if (seen && lost) {
      return {
        cmd: "R",
        turn: 0,
        state: "search-spin",
        detail: "searching — no body in view, spinning right",
        speak: "searching for you, turning right",
      };
    }
    if (seen && !lost) {
      // Brief flicker grace — hold still for a moment.
      return {
        cmd: "S",
        turn: 0,
        state: "hold",
        detail: "body flicker, holding",
        speak: "",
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

  // Very close (often legs-only): pivot to face, don't charge.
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

  if (absErr <= dead) {
    return {
      cmd: "F",
      turn: 0,
      state: "forward",
      detail: `${parts}, ${pts} pts, straight, size ${pct(person.heightRatio)}`,
      speak: "", // no TTS for forward
    };
  }

  const magnitude = Math.min(
    settings.maxTurn,
    Math.max(12, Math.round((absErr / 0.5) * settings.maxTurn))
  );
  const turn = error > 0 ? magnitude : -magnitude;
  const side = turn > 0 ? "right" : "left";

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
