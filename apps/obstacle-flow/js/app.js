import { CarBle } from "./ble.js?v=1.3.5";
import { ShortTts } from "./tts.js?v=1.3.5";
import { CameraSource } from "./camera.js?v=1.3.5";
import { loadOpenCv, registerOpenCvServiceWorker } from "./opencvLoader.js?v=1.3.5";
import { classifyTracks, meanFlow } from "./parallax.js?v=1.3.5";
import { analyzeSectors, suggestDirection } from "./sectors.js?v=1.3.6";
import { Navigator, NavState } from "./navigator.js?v=1.3.5";
import { drawDebug, DEFAULT_LAYERS } from "./debugOverlay.js?v=1.3.5";
import { PerfManager } from "./perf.js?v=1.3.5";
import { runBenchmark, downloadJson } from "./benchmark.js?v=1.3.5";
import { runSyntheticTests } from "./syntheticTests.js?v=1.3.6";
import { estimateFreeSpace, decideNavigation } from "./legacyPerception.js?v=1.3.5";
import {
  DEFAULT_CALIB,
  DEFAULT_PARAMS,
  STORAGE_CALIB,
  STORAGE_PARAMS,
  loadJson,
  saveJson,
} from "./config.js?v=1.3.5";
import {
  horizonYRatio,
  floorRoi,
  floorImageFraction,
  distanceToRow,
  robotCenterColumn,
  corridorHalfWidthPx,
  hasEnoughFloor,
  HANDHELD_FLOOR_PITCH_DEG,
} from "./geometry.js?v=1.3.5";

const ble = new CarBle();
const tts = new ShortTts();
const camera = new CameraSource();
const navigator = new Navigator();

const els = {
  tabs: document.getElementById("tabs"),
  floorWarn: document.getElementById("floor-warn"),
  view: document.getElementById("view"),
  overlay: document.getElementById("overlay"),
  calibView: document.getElementById("calib-view"),
  calibOverlay: document.getElementById("calib-overlay"),
  diag: document.getElementById("diag"),
  log: document.getElementById("log"),
  blePill: document.getElementById("ble-pill"),
  modePill: document.getElementById("mode-pill"),
  camPill: document.getElementById("cam-pill"),
  cvPill: document.getElementById("cv-pill"),
  navPill: document.getElementById("nav-pill"),
  btnBle: document.getElementById("btn-ble"),
  btnHandheld: document.getElementById("btn-handheld"),
  btnLoadCv: document.getElementById("btn-load-cv"),
  btnCam: document.getElementById("btn-cam"),
  btnFloor: document.getElementById("btn-floor"),
  btnLoop: document.getElementById("btn-loop"),
  btnStop: document.getElementById("btn-stop"),
  btnHardRefresh: document.getElementById("btn-hard-refresh"),
  motorsEnabled: document.getElementById("motors-enabled"),
  handheldMode: document.getElementById("handheld-mode"),
  facingMode: document.getElementById("facing-mode"),
  ttsEnabled: document.getElementById("tts-enabled"),
  invertDir: document.getElementById("invert-dir"),
  invertSteer: document.getElementById("invert-steer"),
  algoSelect: document.getElementById("algo-select"),
  testOut: document.getElementById("test-out"),
  calibStats: document.getElementById("calib-stats"),
  cvOverlay: document.getElementById("cv-overlay"),
  cvOverlayTitle: document.getElementById("cv-overlay-title"),
  cvOverlayDetail: document.getElementById("cv-overlay-detail"),
};

let cvLoading = null;

const calib = loadJson(STORAGE_CALIB, DEFAULT_CALIB);
const params = loadJson(STORAGE_PARAMS, DEFAULT_PARAMS);

let cv = null;
let tracker = null;
let floorH = null;
let perf = new PerfManager(params);
let loopOn = false;
let raf = 0;
let lastResult = null;
let exportBundle = { events: [] };
let camFps = 0;
let camFrames = 0;
let camWindow = performance.now();
let lastDriveAt = 0;
let lastSpeak = "";

const procCanvas = document.createElement("canvas");
const overlayCtx = els.overlay.getContext("2d");
const calibOverlayCtx = els.calibOverlay.getContext("2d");

function log(msg) {
  const line = `${new Date().toLocaleTimeString()}  ${msg}`;
  els.log.textContent = `${line}\n${els.log.textContent}`.slice(0, 6000);
  exportBundle.events.push({ t: Date.now(), msg });
}

function setPill(el, ok, text) {
  el.dataset.ok = String(ok);
  el.textContent = text;
}

function syncCalibForm() {
  document.getElementById("cal-rot").value = String(calib.rotation);
  document.getElementById("cal-mirror").checked = calib.mirror;
  document.getElementById("cal-height").value = calib.heightCm;
  document.getElementById("cal-pitch").value = calib.pitchDeg;
  document.getElementById("cal-roll").value = calib.rollDeg;
  document.getElementById("cal-hfov").value = calib.hfovDeg;
  document.getElementById("cal-vfov").value = calib.vfovDeg;
  document.getElementById("cal-offset").value = calib.lateralOffsetCm;
  document.getElementById("cal-width").value = calib.robotWidthCm;
}

function readCalibForm() {
  calib.rotation = Number(document.getElementById("cal-rot").value);
  calib.mirror = document.getElementById("cal-mirror").checked;
  calib.heightCm = Number(document.getElementById("cal-height").value);
  calib.pitchDeg = Number(document.getElementById("cal-pitch").value);
  calib.rollDeg = Number(document.getElementById("cal-roll").value);
  calib.hfovDeg = Number(document.getElementById("cal-hfov").value);
  calib.vfovDeg = Number(document.getElementById("cal-vfov").value);
  calib.lateralOffsetCm = Number(document.getElementById("cal-offset").value);
  calib.robotWidthCm = Number(document.getElementById("cal-width").value);
  camera.setTransform(calib.rotation, calib.mirror);
}

function syncParamsForm() {
  els.algoSelect.value = params.algorithm;
  document.getElementById("p-w").value = params.procWidth;
  document.getElementById("p-h").value = params.procHeight;
  document.getElementById("p-feat").value = params.maxFeatures;
  document.getElementById("p-fps").value = params.targetFps;
  document.getElementById("p-win").value = params.lkWin;
  document.getElementById("p-level").value = params.lkMaxLevel;
  document.getElementById("p-iters").value = params.lkIters;
  document.getElementById("p-sec").value = params.sectors;
  document.getElementById("p-fb").checked = params.enableFbCheck;
  els.motorsEnabled.checked = params.motorsEnabled && !params.handheldMode;
  els.handheldMode.checked = Boolean(params.handheldMode);
  els.facingMode.value = params.facingMode || "environment";
  updateHandheldUi();
}

function updateHandheldUi() {
  const on = Boolean(params.handheldMode);
  setPill(els.modePill, on, on ? "Mode: handheld walk" : "Mode: car");
  if (on) {
    params.motorsEnabled = false;
    els.motorsEnabled.checked = false;
    els.motorsEnabled.disabled = true;
  } else {
    els.motorsEnabled.disabled = false;
  }
  els.btnHandheld.textContent = on ? "Exit handheld walk" : "Handheld walk mode";
}

/** Geometric floor band from Pitch — not a live image classifier. */
function floorVisibleForNav(geoFrac = floorImageFraction(calib)) {
  // Handheld: never hard-block on car-mount pitch; still warn in the banner.
  if (params.handheldMode) return true;
  return geoFrac >= 0.08;
}

function updateFloorWarn(geoFrac = floorImageFraction(calib)) {
  const lookingUp = (calib.pitchDeg || 0) > 5;
  const show =
    (!params.handheldMode && geoFrac < 0.08) ||
    (params.handheldMode && lookingUp);
  els.floorWarn.classList.toggle("show", show);
  if (params.handheldMode && lookingUp) {
    els.floorWarn.textContent = `Pitch is ${calib.pitchDeg}° (looking up / car mount). For floor-facing handheld use Pitch ≈ ${HANDHELD_FLOOR_PITCH_DEG}° in Calibration — or tap Init floor to apply it.`;
  } else if (geoFrac < 0.08) {
    els.floorWarn.textContent = `Calib floor band only ${(geoFrac * 100).toFixed(0)}% (Pitch ${calib.pitchDeg}°). Tilt camera down or lower Pitch in Calibration.`;
  } else {
    els.floorWarn.textContent = "Not enough floor in view — tilt the camera down";
  }
}

/** Apply handheld-friendly pitch when still on car-mount defaults. */
function applyHandheldFloorPitch() {
  if ((calib.pitchDeg || 0) > 5) {
    calib.pitchDeg = HANDHELD_FLOOR_PITCH_DEG;
    syncCalibForm();
    saveJson(STORAGE_CALIB, calib);
    log(
      `Pitch set to ${HANDHELD_FLOOR_PITCH_DEG}° for floor-facing handheld (was looking up)`
    );
    return true;
  }
  return false;
}

function readParamsForm() {
  params.algorithm = els.algoSelect.value;
  params.procWidth = Number(document.getElementById("p-w").value) || 320;
  params.procHeight = Number(document.getElementById("p-h").value) || 240;
  params.maxFeatures = Number(document.getElementById("p-feat").value) || 120;
  params.targetFps = Number(document.getElementById("p-fps").value) || 10;
  params.lkWin = Number(document.getElementById("p-win").value) || 15;
  params.lkMaxLevel = Number(document.getElementById("p-level").value) || 2;
  params.lkIters = Number(document.getElementById("p-iters").value) || 15;
  params.sectors = Number(document.getElementById("p-sec").value) || 10;
  params.enableFbCheck = document.getElementById("p-fb").checked;
  params.handheldMode = els.handheldMode.checked;
  params.facingMode = els.facingMode.value || "environment";
  params.motorsEnabled = els.motorsEnabled.checked && !params.handheldMode;
  updateHandheldUi();
}

function layersFromUi() {
  return {
    features: document.getElementById("lay-features").checked,
    flow: document.getElementById("lay-flow").checked,
    predicted: document.getElementById("lay-pred").checked,
    residuals: document.getElementById("lay-res").checked,
    sectors: document.getElementById("lay-sec").checked,
    ttc: document.getElementById("lay-ttc").checked,
    direction: document.getElementById("lay-dir").checked,
    geometry: document.getElementById("lay-geo").checked,
  };
}

function geometryDebug(w, h) {
  const hy = Math.floor(horizonYRatio(calib) * h);
  const roi = floorRoi(calib, w, h);
  const markers = [20, 30, 50, 75, 100, 150].map((cm) => ({
    cm,
    y: distanceToRow(calib, cm, h),
  }));
  return {
    horizonY: hy,
    floorY0: roi.y0,
    centerCol: robotCenterColumn(calib, w),
    halfCorr: corridorHalfWidthPx(calib, w),
    markers,
    floorFraction: floorImageFraction(calib),
  };
}

function mapCmd(cmd) {
  if (cmd === "F" && els.invertDir.checked) return "B";
  if ((cmd === "L" || cmd === "R") && els.invertSteer.checked) {
    return cmd === "L" ? "R" : "L";
  }
  return cmd;
}

async function sendDrive(cmd) {
  if (params.handheldMode) return; // never drive in walk-debug mode
  if (!ble.connected) return;
  if (!params.motorsEnabled && cmd !== "S") return;
  const c = mapCmd(cmd);
  try {
    await ble.send(c, 0);
  } catch (e) {
    log(`BLE send error: ${e.message}`);
  }
}

function motorsAllowed() {
  return !params.handheldMode && params.motorsEnabled && ble.connected;
}

function speak(text) {
  if (!text || text === lastSpeak) return;
  lastSpeak = text;
  // Longer gap in handheld so walking isn't flooded with TTS.
  tts.say(text, params.handheldMode ? 2200 : 1400);
}

function updateDiag(extra = {}) {
  const ps = perf.stats();
  const r = lastResult || {};
  els.diag.textContent = [
    `camFPS ${camFps.toFixed(1)}  procFPS ${ps.processFps.toFixed(1)}`,
    `avg ${ps.avgMs.toFixed(1)}ms  p95 ${ps.p95Ms.toFixed(1)}ms`,
    `feat ${r.trackCount ?? 0}  inliers ${r.inliers ?? 0}  Hconf ${(r.Hconf ?? 0).toFixed(2)}`,
    `obst ${r.obstacleCount ?? 0}  flow ${((r.meanFlow ?? 0)).toFixed(2)}`,
    `size ${ps.procWidth}x${ps.procHeight}  maxF ${ps.maxFeatures}`,
    `state ${navigator.state}`,
    `reason ${navigator.reason}`,
    `algo ${params.algorithm}  mode ${params.handheldMode ? "handheld" : "car"}  motors ${motorsAllowed() ? "ON" : "off"}`,
    extra.line || "",
  ]
    .filter(Boolean)
    .join("\n");
  setPill(els.navPill, navigator.state === NavState.FORWARD, navigator.state);
}

async function processFlowFrame(frame) {
  if (!tracker || !floorH) return null;
  const w = frame.width;
  const h = frame.height;
  const ctx = procCanvas.getContext("2d", { willReadFrequently: true });
  // procCanvas already is frame.canvas from grab
  const imageData = frame.canvas.getContext("2d").getImageData(0, 0, w, h);
  const roi = floorRoi(calib, w, h);
  const geoFrac = floorImageFraction(calib);
  const floorOk = floorVisibleForNav(geoFrac);
  updateFloorWarn(geoFrac);
  els.calibStats.textContent = `Calib floor band ≈ ${(geoFrac * 100).toFixed(0)}% of image (from Pitch ${calib.pitchDeg}°) · horizon y=${roi.horizonY}`;

  const combined = await tracker.processFrame(
    imageData,
    frame.at,
    {
      maxFeatures: params.maxFeatures,
      lkWin: params.lkWin,
      lkMaxLevel: params.lkMaxLevel,
      lkIters: params.lkIters,
      enableFbCheck: params.enableFbCheck,
      floorPriorityY0: roi.y0,
      floorPriorityY1: roi.y1,
    },
    { ...roi, width: w, height: h }
  );
  const trackRes = {
    tracks: combined.tracks || [],
    detected: combined.detected || 0,
  };
  const Hres = combined.Hres || {
    ok: false,
    H: null,
    inlierMask: [],
    confidence: 0,
  };
  const flowMag = meanFlow(trackRes.tracks);
  const translating = flowMag > 0.85;
  const turning = navigator.turning;

  const classified = classifyTracks(
    trackRes.tracks,
    Hres.ok ? Hres.H : null,
    Hres.inlierMask,
    { minPx: 2.5 }
  );

  const sectorRes = analyzeSectors(
    trackRes.tracks,
    classified.labels,
    Hres.confidence ?? floorH.confidence,
    w,
    h,
    calib,
    {
      sectors: params.sectors,
      turning,
      translating: translating && !turning,
    }
  );
  const suggestion = suggestDirection(sectorRes, { translating: translating && !turning });
  const minTtc = sectorRes.sectors.reduce((m, s) => {
    if (s.ttc == null) return m;
    return m == null ? s.ttc : Math.min(m, s.ttc);
  }, null);

  if (navigator.state === NavState.INITIALIZING && Hres.ok && translating) {
    navigator.markFloorReady();
    speak("Floor ready");
  }

  const decision = navigator.step({
    suggestion,
    Hconf: Hres.confidence ?? floorH.confidence,
    translating,
    floorVisible: floorOk,
    stale: performance.now() - frame.at > 800,
    visionFailed: false,
    minTtc,
    motorsEnabled: motorsAllowed(),
  });

  // Drive pulse (lease-friendly) — skipped in handheld walk mode
  const now = performance.now();
  if (motorsAllowed() && now - lastDriveAt > 280) {
    await sendDrive(decision.cmd);
    lastDriveAt = now;
    if (decision.cmd !== "S") {
      speak(decision.cmd === "F" ? "forward" : decision.cmd === "L" ? "left" : "right");
    }
  } else if (params.handheldMode) {
    // Short cue of what the car *would* do while you walk
    const c = decision.suggested || decision.cmd;
    if (c === "F") speak("was forward");
    else if (c === "L") speak("was left");
    else if (c === "R") speak("was right");
  }

  const geo = geometryDebug(w, h);
  drawDebug(
    overlayCtx,
    frame,
    {
      tracks: trackRes.tracks,
      labels: classified.labels,
      sectors: sectorRes.sectors,
      suggestion: { cmd: decision.suggested || decision.cmd },
      geometry: geo,
      H: Hres.H,
    },
    layersFromUi()
  );
  // Fit overlay CSS via stage; also copy to view
  els.view.width = w;
  els.view.height = h;
  els.view.getContext("2d").drawImage(frame.canvas, 0, 0);

  return {
    trackCount: trackRes.tracks.length,
    inliers: floorH.inliers,
    Hconf: floorH.confidence,
    obstacleCount: classified.obstacleCount,
    meanFlow: flowMag,
    decision,
    suggestion,
    sectorRes,
  };
}

function processLegacyFrame(frame) {
  const w = frame.width;
  const h = frame.height;
  const imageData = frame.canvas.getContext("2d").getImageData(0, 0, w, h);
  const metrics = estimateFreeSpace({ imageData, width: w, height: h });
  const decisionNav = decideNavigation(metrics);
  const geoFrac = floorImageFraction(calib);
  const floorOk = floorVisibleForNav(geoFrac);
  updateFloorWarn(geoFrac);

  // Legacy path does not need optical-flow floor init.
  if (!navigator.floorInitDone || navigator.state === NavState.INITIALIZING) {
    navigator.markFloorReady();
  }

  const suggestion = {
    cmd: decisionNav.cmd,
    reason: decisionNav.detail,
    side:
      decisionNav.cmd === "L" ? "left" : decisionNav.cmd === "R" ? "right" : "center",
  };
  const decision = navigator.step({
    suggestion,
    Hconf: 0.5,
    translating: true,
    floorVisible: floorOk,
    stale: false,
    visionFailed: false,
    minTtc: null,
    motorsEnabled: motorsAllowed(),
  });

  // Fake sectors for overlay from L/C/R clear
  const sectors = [];
  for (let i = 0; i < 10; i += 1) {
    const third = i < 3 ? metrics.leftClear : i < 7 ? metrics.centerClear : metrics.rightClear;
    sectors.push({
      index: i,
      x0: (i / 10) * w,
      x1: ((i + 1) / 10) * w,
      state: third > 0.33 ? "CLEAR" : "BLOCKED",
      ttc: null,
      inCorridor: i >= 3 && i <= 6,
      confFloor: third,
      confObst: 1 - third,
      floor: 0,
      obst: 0,
      uncertain: 0,
      total: 1,
    });
  }

  els.view.width = w;
  els.view.height = h;
  els.view.getContext("2d").drawImage(frame.canvas, 0, 0);
  drawDebug(
    overlayCtx,
    frame,
    {
      tracks: [],
      labels: [],
      sectors,
      suggestion: { cmd: decision.cmd },
      geometry: geometryDebug(w, h),
    },
    layersFromUi()
  );

  void (async () => {
    if (motorsAllowed()) await sendDrive(decision.cmd);
  })();

  return {
    trackCount: 0,
    inliers: 0,
    Hconf: 0,
    obstacleCount: 0,
    meanFlow: 0,
    decision,
    suggestion,
  };
}

async function tickFrame() {
  if (!loopOn || !camera.ready) return;
  camera.setTransform(calib.rotation, calib.mirror);
  const frame = camera.grabNormalized(
    procCanvas,
    params.procWidth,
    params.procHeight
  );
  if (!frame) return;

  camFrames += 1;
  const now = performance.now();
  if (now - camWindow > 1000) {
    camFps = camFrames / ((now - camWindow) / 1000);
    camFrames = 0;
    camWindow = now;
  }

  if (!perf.begin(frame.frameId)) {
    updateDiag();
    return;
  }

  try {
    if (params.algorithm === "legacy") {
      lastResult = processLegacyFrame(frame);
    } else {
      if (!cv) throw new Error("OpenCV not ready");
      lastResult = await processFlowFrame(frame);
    }
  } catch (e) {
    log(`vision: ${e.message}`);
    // Don't emergency-stop the whole session on a single worker glitch.
    updateDiag({ line: `vision error: ${e.message}` });
  } finally {
    perf.end();
  }
  updateDiag();
}

function loop() {
  if (!loopOn) return;
  void tickFrame().finally(() => {
    const interval = 1000 / Math.max(4, params.targetFps);
    raf = setTimeout(loop, interval);
  });
}

function showCvOverlay(title, detail) {
  els.cvOverlay.hidden = false;
  if (title) els.cvOverlayTitle.textContent = title;
  if (detail) els.cvOverlayDetail.textContent = detail;
}

function hideCvOverlay() {
  els.cvOverlay.hidden = true;
}

/** Lazy-load OpenCV only when the flow algorithm needs it. */
async function ensureOpenCv() {
  if (cv) return cv;
  if (cvLoading) return cvLoading;

  showCvOverlay(
    "Loading OpenCV",
    "Runs in a Web Worker — the seconds counter should keep moving."
  );
  speak("Loading OpenCV");

  cvLoading = loadOpenCv((status) => {
    setPill(els.cvPill, false, status.slice(0, 40));
    els.cvOverlayTitle.textContent = status;
    if (els.cvOverlayDetail) els.cvOverlayDetail.textContent = status;
    log(status);
  })
    .then(async ({ client, source, seconds }) => {
      cv = client;
      tracker = client;
      floorH = client;
      setPill(els.cvPill, true, "OpenCV ready");
      const msg = `OpenCV ready${seconds ? ` (${seconds}s)` : ""} (worker)`;
      showCvOverlay(msg, "You can start the debug loop.");
      log(`OpenCV ready (source=${source}${seconds != null ? `, ${seconds}s` : ""}).`);
      speak("ready");
      if (els.btnLoadCv) els.btnLoadCv.textContent = "OpenCV ready";
      await new Promise((r) => setTimeout(r, 1500));
      return cv;
    })
    .catch((e) => {
      setPill(els.cvPill, false, "OpenCV failed");
      showCvOverlay("OpenCV failed", e.message);
      log(e.message);
      params.algorithm = "legacy";
      els.algoSelect.value = "legacy";
      speak("Failed — floor color");
      throw e;
    })
    .finally(async () => {
      cvLoading = null;
      await new Promise((r) => setTimeout(r, 1200));
      hideCvOverlay();
    });

  return cvLoading;
}

async function startLoop() {
  if (loopOn) return;
  if (!camera.ready) {
    speak("No camera");
    return;
  }
  readParamsForm();
  readCalibForm();
  if (params.algorithm === "flow") {
    try {
      await ensureOpenCv();
    } catch {
      return;
    }
  }
  loopOn = true;
  els.btnLoop.textContent = "Stop loop";
  speak("loop");
  log("loop start");
  loop();
}

function stopLoop() {
  loopOn = false;
  clearTimeout(raf);
  els.btnLoop.textContent = "Start loop";
  void sendDrive("S");
}

async function emergency() {
  navigator.emergencyStop("Manual emergency stop");
  stopLoop();
  params.motorsEnabled = false;
  els.motorsEnabled.checked = false;
  await sendDrive("S");
  speak("stop");
  updateDiag();
}

// ---- UI wiring ----
els.tabs.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-tab]");
  if (!btn) return;
  const tab = btn.dataset.tab;
  els.tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
  document.querySelectorAll(".panel-section").forEach((p) => {
    p.classList.toggle("active", p.dataset.panel === tab);
  });
});

els.btnBle.addEventListener("click", async () => {
  tts.unlock();
  try {
    if (ble.connected) {
      await sendDrive("S");
      await ble.disconnect();
      setPill(els.blePill, false, "BLE off");
      els.btnBle.textContent = "Connect car";
      speak("disconnected");
      return;
    }
    await ble.connect();
    setPill(els.blePill, true, "BLE connected");
    els.btnBle.textContent = "Disconnect";
    speak("connected");
  } catch (e) {
    log(e.message);
    speak("BLE failed");
  }
});

async function enableHandheldMode(on) {
  params.handheldMode = Boolean(on);
  if (params.handheldMode) {
    params.motorsEnabled = false;
    params.facingMode = params.facingMode || "environment";
    els.facingMode.value = params.facingMode;
    readCalibForm();
    if (applyHandheldFloorPitch()) {
      speak("pitch for floor");
    }
  }
  els.handheldMode.checked = params.handheldMode;
  updateHandheldUi();
  updateFloorWarn();
  saveJson(STORAGE_PARAMS, params);
  speak(params.handheldMode ? "Handheld walk" : "Mode: car");
  log(params.handheldMode ? "handheld walk-debug ON (no BLE/motors)" : "handheld OFF");
}

els.btnHandheld.addEventListener("click", async () => {
  tts.unlock();
  await enableHandheldMode(!params.handheldMode);
  if (params.handheldMode) {
    // Camera first (light). OpenCV only if flow algo — may freeze briefly.
    try {
      readCalibForm();
      await camera.start(params.facingMode || "environment");
      setPill(els.camPill, true, "Camera on");
      els.btnLoop.disabled = false;
      if (params.algorithm === "flow") {
        await ensureOpenCv();
      }
      navigator.startInit();
      void floorH?.reset?.();
      void tracker?.reset?.();
      if (!loopOn) await startLoop();
      speak("Walk slowly");
      log("handheld: camera + floor init + loop");
    } catch (e) {
      log(e.message);
      speak("failed");
    }
  }
});

els.btnLoadCv.addEventListener("click", async () => {
  tts.unlock();
  try {
    await ensureOpenCv();
  } catch {
    // logged inside ensureOpenCv
  }
});

els.handheldMode.addEventListener("change", () => {
  void enableHandheldMode(els.handheldMode.checked);
});

els.facingMode.addEventListener("change", async () => {
  tts.unlock();
  params.facingMode = els.facingMode.value || "environment";
  saveJson(STORAGE_PARAMS, params);
  log(`switching camera → ${params.facingMode}`);
  try {
    // Always restart stream so selfie ↔ rear actually changes on iOS/Bluefy.
    await camera.start(params.facingMode, { forceRestart: true });
    setPill(els.camPill, true, params.facingMode === "user" ? "selfie" : "rear");
    els.btnLoop.disabled = false;
    speak(params.facingMode === "user" ? "selfie" : "rear");
    void tracker?.reset?.();
    void floorH?.reset?.();
  } catch (e) {
    log(`camera switch failed: ${e.message}`);
    speak("Camera switch failed");
    setPill(els.camPill, false, "Camera failed");
  }
});

els.btnCam.addEventListener("click", async () => {
  tts.unlock();
  try {
    readCalibForm();
    readParamsForm();
    await camera.start(params.facingMode || "environment");
    setPill(els.camPill, true, "Camera on");
    els.btnLoop.disabled = false;
    speak("camera");
    log(`camera on facing=${params.facingMode}`);
    updateDiag({ line: "camera on — starting preview loop" });
    if (!loopOn) await startLoop();
  } catch (e) {
    log(e.message);
    speak("Camera failed");
    updateDiag({ line: `camera failed: ${e.message}` });
  }
});

els.btnFloor.addEventListener("click", async () => {
  tts.unlock();
  readCalibForm();
  if (params.handheldMode) {
    applyHandheldFloorPitch();
  }
  updateFloorWarn();
  navigator.startInit();
  void floorH?.reset?.();
  void tracker?.reset?.();
  const tip =
    params.algorithm === "flow"
      ? "Floor init ON — walk slowly forward; watch Hconf in the diag panel"
      : "Floor init ON — floor-color mode is ready (no walk required)";
  log(tip);
  speak(params.algorithm === "flow" ? "Walk slowly forward" : "Floor ready");
  updateDiag({ line: tip });
  if (!loopOn) await startLoop();
  // Legacy can complete immediately once the loop runs.
  if (params.algorithm === "legacy") {
    navigator.markFloorReady();
    updateDiag({ line: "Floor init complete (legacy)" });
  }
});

els.btnLoop.addEventListener("click", async () => {
  tts.unlock();
  readParamsForm();
  if (loopOn) {
    stopLoop();
    speak("stopped");
  } else await startLoop();
});

async function hardRefresh() {
  tts.unlock();
  log("Hard refresh: clearing SW + Cache Storage…");
  speak("refresh");
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  } catch (e) {
    log(`SW unregister: ${e.message}`);
  }
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch (e) {
    log(`cache clear: ${e.message}`);
  }
  // Bypass HTTP cache with a fresh query string.
  const url = new URL(location.href);
  url.searchParams.set("_r", String(Date.now()));
  location.replace(url.toString());
}

els.btnHardRefresh?.addEventListener("click", () => {
  void hardRefresh();
});

els.btnStop.addEventListener("click", () => {
  tts.unlock();
  void emergency();
});

els.motorsEnabled.addEventListener("change", () => {
  if (params.handheldMode) {
    els.motorsEnabled.checked = false;
    params.motorsEnabled = false;
    speak("Motors off in walk mode");
    return;
  }
  params.motorsEnabled = els.motorsEnabled.checked;
  saveJson(STORAGE_PARAMS, params);
  if (!params.motorsEnabled) void sendDrive("S");
  speak(params.motorsEnabled ? "motors" : "debug");
});

els.ttsEnabled.addEventListener("change", () => tts.setEnabled(els.ttsEnabled.checked));

els.algoSelect.addEventListener("change", () => {
  params.algorithm = els.algoSelect.value;
  saveJson(STORAGE_PARAMS, params);
  void tracker?.reset?.();
  void floorH?.reset?.();
  navigator.reset();
});

document.getElementById("btn-save-calib").addEventListener("click", () => {
  readCalibForm();
  saveJson(STORAGE_CALIB, calib);
  speak("saved");
  log("calib saved");
});

document.getElementById("btn-save-params").addEventListener("click", () => {
  readParamsForm();
  saveJson(STORAGE_PARAMS, params);
  speak("saved");
});

document.getElementById("btn-validate").addEventListener("click", () => {
  readCalibForm();
  const frac = floorImageFraction(calib);
  const lines = [
    `Image orientation: rot ${calib.rotation} mirror ${calib.mirror}`,
    `pitch ${calib.pitchDeg}° · floor in image ≈ ${(frac * 100).toFixed(0)}%`,
    frac < 0.08 ? "⚠️ Not enough floor — tilt camera down" : "✓ Geometric floor visible",
    "Manual check: physical L/R, distance marks vs real floor, flow while moving forward",
  ];
  alert(lines.join("\n"));
});

document.getElementById("btn-synth").addEventListener("click", () => {
  const res = runSyntheticTests();
  els.testOut.textContent = JSON.stringify(res, null, 2);
  exportBundle.synthetic = res;
  speak(`${res.passed} passed`);
});

document.getElementById("btn-export").addEventListener("click", () => {
  downloadJson(
    {
      ...exportBundle,
      calib,
      params,
      lastResult,
      perf: perf.stats(),
      at: new Date().toISOString(),
    },
    `obstacle-flow-${Date.now()}.json`
  );
});

document.getElementById("btn-bench").addEventListener("click", async () => {
  if (!camera.ready) {
    els.testOut.textContent = "Need camera";
    return;
  }
  try {
    await ensureOpenCv();
  } catch {
    els.testOut.textContent = "OpenCV failed";
    return;
  }
  stopLoop();
  params.motorsEnabled = false;
  els.motorsEnabled.checked = false;
  const report = await runBenchmark(
    async () => {
      camera.setTransform(calib.rotation, calib.mirror);
      const frame = camera.grabNormalized(
        procCanvas,
        params.procWidth,
        params.procHeight
      );
      if (!frame || !perf.begin(frame.frameId)) return null;
      try {
        await processFlowFrame(frame);
      } finally {
        return perf.end();
      }
    },
    (cfg) => {
      params.procWidth = cfg.procWidth;
      params.procHeight = cfg.procHeight;
      params.maxFeatures = cfg.maxFeatures;
      void tracker?.reset?.();
    },
    (msg) => {
      els.testOut.textContent = msg;
    }
  );
  exportBundle.benchmark = report;
  els.testOut.textContent = JSON.stringify(report, null, 2);
  speak("Benchmark");
  syncParamsForm();
});

// Calibration live preview when on calib tab
setInterval(() => {
  const calibPanel = document.querySelector('.panel-section[data-panel="calib"]');
  if (!calibPanel?.classList.contains("active") || !camera.ready) return;
  readCalibForm();
  const frame = camera.grabNormalized(procCanvas, 480, 320);
  if (!frame) return;
  els.calibView.width = frame.width;
  els.calibView.height = frame.height;
  els.calibView.getContext("2d").drawImage(frame.canvas, 0, 0);
  drawDebug(
    calibOverlayCtx,
    frame,
    {
      tracks: [],
      labels: [],
      sectors: [],
      suggestion: null,
      geometry: geometryDebug(frame.width, frame.height),
    },
    { ...DEFAULT_LAYERS, features: false, flow: false, residuals: false, sectors: false, direction: false, geometry: true }
  );
}, 200);

ble.onConnectionChange = (ok) => {
  setPill(els.blePill, ok, ok ? "BLE connected" : "BLE off");
  if (!ok) {
    navigator.emergencyStop("BLE disconnected");
    void sendDrive("S");
  }
};

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    navigator.emergencyStop("Browser in background");
    stopLoop();
    void sendDrive("S");
  }
});

window.addEventListener("pagehide", () => {
  stopLoop();
  void ble.stop();
  camera.stop();
});

// Boot
syncCalibForm();
syncParamsForm();
camera.setTransform(calib.rotation, calib.mirror);
tts.setEnabled(els.ttsEnabled.checked);
log("Obstacle Flow v1.3.5 — floor init + handheld pitch — OpenCV in Worker — English UI");
updateHandheldUi();
setPill(els.cvPill, false, "OpenCV not loaded");
if (els.btnLoadCv) els.btnLoadCv.textContent = "Load OpenCV (heavy)";

void registerOpenCvServiceWorker();
// Do NOT auto-load OpenCV on boot — WASM compile freezes iPhone X for a long time.
