/**
 * OpenCV optical-flow perception for apartment-nav.
 * Maps worker tracks + sectors into the same { metrics, decision } shape
 * used by the legacy luminance path.
 */

import { VisionWorkerClient } from "./vision/visionWorkerClient.js";
import { CAR_CALIB, floorRoi } from "./vision/geometry.js";
import { classifyTracks, meanFlow } from "./vision/parallax.js";
import { analyzeSectors, suggestDirection } from "./vision/sectors.js";

let client = null;
let ready = false;
let usingFallback = false;
let lastStatus = "";

export function isOpenCvReady() {
  return ready && Boolean(client?.ready);
}

export function isUsingLuminanceFallback() {
  return usingFallback;
}

export function lastOpenCvStatus() {
  return lastStatus;
}

/**
 * Boot OpenCV worker once. On failure, marks luminance fallback.
 * @param {(msg: string) => void} onStatus
 */
export async function ensureOpenCvReady(onStatus) {
  if (ready && client?.ready) {
    usingFallback = false;
    return { ok: true, source: "opencv" };
  }
  try {
    client = new VisionWorkerClient();
    await client.init((text) => {
      lastStatus = text;
      onStatus?.(text);
    });
    ready = true;
    usingFallback = false;
    lastStatus = "OpenCV ready";
    onStatus?.("OpenCV ready");
    return { ok: true, source: "opencv" };
  } catch (e) {
    ready = false;
    client = null;
    usingFallback = true;
    lastStatus = e.message || String(e);
    onStatus?.(`OpenCV failed — luminance fallback (${lastStatus})`);
    return { ok: false, source: "luminance", error: lastStatus };
  }
}

function sectorClearRatio(sectors, predicate) {
  const subset = sectors.filter(predicate);
  if (!subset.length) return 0;
  let clear = 0;
  for (const s of subset) {
    if (s.state === "CLEAR") clear += 1;
    else if (s.state === "UNKNOWN") clear += 0.25;
  }
  return Math.max(0, Math.min(1, clear / subset.length));
}

function suggestionToDecision(suggestion, sectorRes, flowMag) {
  const cmd = suggestion?.cmd || "S";
  const corridor = sectorRes.sectors.filter((s) => s.inCorridor);
  const blockedHard = corridor.some((s) => s.state === "BLOCKED");
  const absSide =
    Math.abs(
      sectorClearRatio(sectorRes.sectors, (s) => s.index < 4) -
        sectorClearRatio(sectorRes.sectors, (s) => s.index > 5)
    );

  let targetDegrees = 0;
  if (cmd === "L" || cmd === "R") {
    targetDegrees = blockedHard ? 26 : absSide > 0.35 ? 22 : 16;
    targetDegrees = Math.max(12, Math.min(30, targetDegrees));
  }

  const speak =
    cmd === "F"
      ? suggestion?.reason?.startsWith("Stationary")
        ? "creeping to measure"
        : "road clear"
      : cmd === "L"
        ? "road blocked, turning left"
        : cmd === "R"
          ? "road blocked, turning right"
          : "stopping";

  return {
    cmd,
    turn: 0,
    targetDegrees,
    state:
      cmd === "F"
        ? "forward"
        : cmd === "L"
          ? "turn-left-opencv"
          : cmd === "R"
            ? "turn-right-opencv"
            : "stop-opencv",
    detail: `${suggestion?.reason || "opencv"} | flow ${flowMag.toFixed(2)}`,
    speak,
  };
}

/**
 * @param {{ imageData: ImageData, width: number, height: number }} sample
 * @returns {Promise<{ metrics: object, decision: object, source: string }>}
 */
export async function buildOpenCvDecision(sample) {
  if (!client?.ready) {
    throw new Error("OpenCV worker not ready");
  }
  const { imageData, width, height } = sample;
  const calib = CAR_CALIB;
  const roi = floorRoi(calib, width, height);

  const combined = await client.processFrame(
    imageData,
    performance.now(),
    {
      maxFeatures: 100,
      lkWin: 15,
      lkMaxLevel: 2,
      lkIters: 12,
      enableFbCheck: true,
      floorPriorityY0: roi.y0,
      floorPriorityY1: roi.y1,
    },
    { ...roi, width, height }
  );

  const tracks = combined.tracks || [];
  const Hres = combined.Hres || { ok: false, H: null, inlierMask: [], confidence: 0 };
  const Hconf = Hres.confidence ?? client.confidence ?? 0;
  const flowMag = meanFlow(tracks);
  const translating = flowMag > 0.85;

  const classified = classifyTracks(
    tracks,
    Hres.ok ? Hres.H : null,
    Hres.inlierMask,
    { minPx: 2.5 }
  );

  const sectorRes = analyzeSectors(
    tracks,
    classified.labels,
    Hconf,
    width,
    height,
    calib,
    { sectors: 10, turning: false, translating }
  );
  const suggestion = suggestDirection(sectorRes, { translating });

  // Weak floor model while moving: do not invent CLEAR. Keep L/R turns.
  let decision = suggestionToDecision(suggestion, sectorRes, flowMag);
  if (Hconf < 0.3 && translating && suggestion.cmd === "F") {
    decision = {
      cmd: "S",
      turn: 0,
      targetDegrees: 0,
      state: "wait-vision",
      detail: `waiting for floor model (Hconf ${Hconf.toFixed(2)})`,
      speak: "stopping",
    };
  }

  const leftClear = sectorClearRatio(sectorRes.sectors, (s) => s.index < 3);
  const centerClear = sectorClearRatio(sectorRes.sectors, (s) => s.index >= 3 && s.index <= 6);
  const rightClear = sectorClearRatio(sectorRes.sectors, (s) => s.index > 6);

  return {
    source: "opencv",
    metrics: {
      leftClear,
      centerClear,
      rightClear,
      leftObs: 1 - leftClear,
      centerObs: 1 - centerClear,
      rightObs: 1 - rightClear,
      yStartRatio: roi.y0 / Math.max(1, height),
      Hconf,
      flowMag,
      trackCount: tracks.length,
      obstacleCount: classified.obstacleCount,
    },
    decision,
  };
}
