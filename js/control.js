/**
 * Conservative follow-me policy for a shaky differential-drive car.
 * Any detected body part is enough to steer; only "too close" / lost stop it.
 * Motion is forward-only (F with optional turn) or stop — never reverse (B).
 */

export function decideFollow(person, settings) {
  if (!person) {
    return {
      cmd: "S",
      turn: 0,
      state: "searching",
      detail: "no body part in view",
      speak: "looking for you",
    };
  }

  const parts = person.parts || "body";
  const pts = person.pointCount || 0;

  // Too-close uses body span. Single keypoints get padded boxes, so keep threshold high.
  if (person.heightRatio >= settings.tooClose) {
    return {
      cmd: "S",
      turn: 0,
      state: "too-close",
      detail: `${parts} too close (${pct(person.heightRatio)})`,
      speak: `${parts} too close, stopping`,
    };
  }

  // Optional far filter — only if enabled via a meaningful minHeight (> ~3%).
  if (settings.minHeight > 0.03 && person.heightRatio < settings.minHeight && pts <= 2) {
    return {
      cmd: "F",
      turn: 0,
      state: "approach",
      detail: `${parts} weak/far (${pct(person.heightRatio)}), creeping forward`,
      speak: `saw ${parts}, coming closer`,
    };
  }

  const error = person.cx - 0.5;
  const dead = settings.deadzone / 100;

  if (Math.abs(error) <= dead) {
    return {
      cmd: "F",
      turn: 0,
      state: "forward",
      detail: `${parts}, ${pts} points, straight, size ${pct(person.heightRatio)}`,
      speak: `following ${parts} straight`,
    };
  }

  const magnitude = Math.min(
    settings.maxTurn,
    Math.round((Math.abs(error) / 0.5) * settings.maxTurn)
  );
  const turn = error > 0 ? magnitude : -magnitude;
  const side = turn > 0 ? "right" : "left";

  return {
    cmd: "F",
    turn,
    state: `arc-${side}`,
    detail: `${parts}: steer ${side} ${turn}, size ${pct(person.heightRatio)}`,
    speak: `saw ${parts}, turning ${side}`,
  };
}

function pct(ratio) {
  return `${Math.round(ratio * 100)}%`;
}
