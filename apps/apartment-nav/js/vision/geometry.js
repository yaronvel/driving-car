/** On-car mount geometry helpers for sector corridor. */

function deg2rad(d) {
  return (d * Math.PI) / 180;
}

export function horizonYRatio(calib) {
  const pitch = deg2rad(calib.pitchDeg || 0);
  const vfov = deg2rad(Math.max(20, calib.vfovDeg || 54));
  const fromCenter = pitch / (vfov / 2);
  const y = 0.5 + fromCenter * 0.5;
  return Math.max(0.05, Math.min(0.98, y));
}

export function floorRoi(calib, width, height) {
  const hy = Math.floor(horizonYRatio(calib) * height);
  const y0 = Math.min(height - 2, Math.max(0, hy + 1));
  return { x0: 0, y0, x1: width, y1: height, horizonY: hy };
}

export function robotCenterColumn(calib, width) {
  const hfov = deg2rad(Math.max(20, calib.hfovDeg || 70));
  const offset = calib.lateralOffsetCm || 0;
  const z = 50;
  const f = width / (2 * Math.tan(hfov / 2));
  const dx = (-offset / z) * f;
  return Math.round(width / 2 + dx);
}

export function corridorHalfWidthPx(calib, width, atDistCm = 50) {
  const hfov = deg2rad(Math.max(20, calib.hfovDeg || 70));
  const f = width / (2 * Math.tan(hfov / 2));
  const halfRobot = (calib.robotWidthCm || 16) / 2;
  return Math.max(4, Math.round((halfRobot / Math.max(1, atDistCm)) * f));
}

/** Default on-car selfie landscape mount. */
export const CAR_CALIB = {
  heightCm: 12,
  pitchDeg: 28,
  rollDeg: 0,
  hfovDeg: 70,
  vfovDeg: 54,
  lateralOffsetCm: 4,
  robotWidthCm: 16,
};
