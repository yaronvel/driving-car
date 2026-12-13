/**
 * Camera mount geometry for landscape iPhone X (selfie, pitch up ~28°).
 * Coordinates: x right, y down, origin top-left of processed landscape frame.
 */

function deg2rad(d) {
  return (d * Math.PI) / 180;
}

/**
 * Approximate row of the geometric horizon in the image (0 = top, 1 = bottom).
 * Pitch > 0 looks up → horizon moves down. Pitch 0 → horizon near vertical center
 * for typical FOV; looking up moves it lower (more sky), looking down moves it up.
 */
export function horizonYRatio(calib) {
  const pitch = deg2rad(calib.pitchDeg || 0);
  const vfov = deg2rad(Math.max(20, calib.vfovDeg || 54));
  // Angle from optical axis to horizon (horizontal). Looking up by pitch means
  // horizon is pitch radians below the principal point.
  const fromCenter = pitch / (vfov / 2);
  // y increases downward: looking up → horizon lower in frame.
  const y = 0.5 + fromCenter * 0.5;
  return Math.max(0.05, Math.min(0.98, y));
}

/** Fraction of image height that can geometrically contain floor (below horizon). */
export function floorImageFraction(calib) {
  return Math.max(0, 1 - horizonYRatio(calib));
}

export function floorRoi(calib, width, height) {
  const hy = Math.floor(horizonYRatio(calib) * height);
  // Only rows below horizon are plausible floor; tighten a bit above bottom.
  const y0 = Math.min(height - 2, Math.max(0, hy + 1));
  const y1 = height;
  return { x0: 0, y0, x1: width, y1, horizonY: hy };
}

/**
 * Project ground distance (cm) ahead of camera to image row, pinhole approx.
 * Returns null if not visible (above horizon / behind).
 */
export function distanceToRow(calib, distCm, height) {
  const h = Math.max(1, calib.heightCm || 12);
  const pitch = deg2rad(calib.pitchDeg || 0);
  const vfov = deg2rad(Math.max(20, calib.vfovDeg || 54));
  // Depression angle from optical axis to a point at distance d on the floor.
  const lookDown = Math.atan2(h, Math.max(1, distCm)) - pitch;
  const half = vfov / 2;
  if (lookDown < -half || lookDown > half) return null;
  const yNorm = 0.5 + lookDown / vfov; // 0 top … 1 bottom
  if (yNorm < 0 || yNorm > 1) return null;
  return Math.round(yNorm * (height - 1));
}

/**
 * Robot centerline column accounting for lateral camera offset.
 * Positive offsetCm = camera right of robot center → centerline appears left in image.
 */
export function robotCenterColumn(calib, width) {
  const hfov = deg2rad(Math.max(20, calib.hfovDeg || 70));
  const offset = calib.lateralOffsetCm || 0;
  // At ~50cm ahead, lateral pixel shift ≈ f * offset / Z with f ≈ width/(2 tan(hfov/2))
  const z = 50;
  const f = width / (2 * Math.tan(hfov / 2));
  const dx = (-offset / z) * f;
  return Math.round(width / 2 + dx);
}

/** Corridor half-width in pixels at reference distance for robotWidthCm. */
export function corridorHalfWidthPx(calib, width, atDistCm = 50) {
  const hfov = deg2rad(Math.max(20, calib.hfovDeg || 70));
  const f = width / (2 * Math.tan(hfov / 2));
  const halfRobot = (calib.robotWidthCm || 16) / 2;
  return Math.max(4, Math.round((halfRobot / Math.max(1, atDistCm)) * f));
}

export function hasEnoughFloor(calib, minFraction = 0.08) {
  return floorImageFraction(calib) >= minFraction;
}

/** Suggested pitch (deg) when holding the phone toward the floor. */
export const HANDHELD_FLOOR_PITCH_DEG = -22;
