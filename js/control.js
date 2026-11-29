/**
 * Conservative follow-me policy for a shaky differential-drive car.
 *
 * Returns a motion decision from a person observation + settings.
 */

export function decideFollow(person, settings) {
  if (!person) {
    return {
      cmd: "S",
      turn: 0,
      state: "searching",
      detail: "no person in view",
      speak: "looking for you",
    };
  }

  if (person.heightRatio < settings.minHeight) {
    return {
      cmd: "S",
      turn: 0,
      state: "too-far",
      detail: `person too small (${pct(person.heightRatio)})`,
      speak: "you are too far",
    };
  }

  if (person.heightRatio >= settings.tooClose) {
    return {
      cmd: "S",
      turn: 0,
      state: "too-close",
      detail: `person too close (${pct(person.heightRatio)})`,
      speak: "too close, stopping",
    };
  }

  // Camera x: 0 left … 1 right. Error > 0 means person is to the right.
  const error = person.cx - 0.5;
  const dead = settings.deadzone / 100;

  if (Math.abs(error) <= dead) {
    return {
      cmd: "F",
      turn: 0,
      state: "forward",
      detail: `centered, height ${pct(person.heightRatio)}`,
      speak: "following straight",
    };
  }

  // Positive turn = right in firmware (slow right wheel when going forward).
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
    detail: `steer ${side} ${turn}, height ${pct(person.heightRatio)}`,
    speak: `turning ${side}`,
  };
}

function pct(ratio) {
  return `${Math.round(ratio * 100)}%`;
}
