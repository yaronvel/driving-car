/** Shared defaults and localStorage keys for obstacle-flow. */

export const STORAGE_CALIB = "obstacle-flow-calib-v1";
export const STORAGE_PARAMS = "obstacle-flow-params-v1";

export const DEFAULT_CALIB = {
  heightCm: 12,
  pitchDeg: 28, // positive = looking upward
  rollDeg: 0,
  hfovDeg: 70,
  vfovDeg: 54,
  lateralOffsetCm: 4, // camera toward one end of phone
  robotWidthCm: 16,
  rotation: 90, // 0|90|180|270 — normalize selfie landscape
  mirror: false,
};

export const DEFAULT_PARAMS = {
  procWidth: 320,
  procHeight: 240,
  maxFeatures: 120,
  targetFps: 10,
  lkWin: 15,
  lkMaxLevel: 2,
  lkIters: 15,
  sectors: 10,
  enableFbCheck: true,
  algorithm: "legacy", // "flow" | "legacy" — default legacy until OpenCV loads cleanly on mobile
  motorsEnabled: false,
  handheldMode: true, // walk-around debug without car
  facingMode: "environment",
};

export function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { ...fallback };
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return { ...fallback };
  }
}

export function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore
  }
}
