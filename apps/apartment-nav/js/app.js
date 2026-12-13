import { CarBle } from "./ble.js";
import { DebugTts } from "./tts.js";
import { CameraPreview } from "./camera.js";
import { Compass } from "./compass.js";
import { TurnController } from "./turnController.js";
import { decideNavigation, estimateFreeSpace } from "./perception.js";
import {
  ensureOpenCvReady,
  buildOpenCvDecision,
  isOpenCvReady,
  isUsingLuminanceFallback,
} from "./opencvPerception.js";
import { runNavDebugTests } from "./navDebugTests.js";

const ble = new CarBle();
const tts = new DebugTts();
const compass = new Compass();
const camera = new CameraPreview(
  document.getElementById("camera"),
  document.getElementById("overlay")
);

const els = {
  blePill: document.getElementById("ble-pill"),
  camPill: document.getElementById("cam-pill"),
  compassPill: document.getElementById("compass-pill"),
  algoPill: document.getElementById("algo-pill"),
  cvPill: document.getElementById("cv-pill"),
  btnBle: document.getElementById("btn-ble"),
  btnCam: document.getElementById("btn-cam"),
  btnCompass: document.getElementById("btn-compass"),
  btnAlgo: document.getElementById("btn-algo"),
  btnStop: document.getElementById("btn-stop"),
  hudState: document.getElementById("hud-state"),
  hudDetail: document.getElementById("hud-detail"),
  log: document.getElementById("log"),
  ttsEnabled: document.getElementById("tts-enabled"),
  dryRun: document.getElementById("dry-run"),
  invertDirections: document.getElementById("invert-directions"),
  invertSteer: document.getElementById("invert-steer"),
  loopMs: document.getElementById("loop-ms"),
  loopMsOut: document.getElementById("loop-ms-out"),
  appVersion: document.getElementById("app-version"),
};

let navRunning = false;
let navBusy = false;
let lastCommand = "S";
let lastForwardSpeakAt = 0;
/** Heading to hold while creeping forward (set after each deliberate turn). */
let courseHeading = null;

const FORWARD_PULSE_MS = 180;
const FORWARD_PAUSE_MS = 420;
const DRIFT_THRESHOLD_DEG = 7;

const turnController = new TurnController({
  compass,
  sendDrive: (cmd, turn) => sendDrive(cmd, turn),
  stopDrive: () => sendDrive("S", 0),
  speak: (text, opts) => tts.speak(text, opts),
  speakWait: (text, opts) => tts.speakWait(text, opts),
  log,
  isDryRun: () => els.dryRun.checked,
  isAlive: () => navRunning && ble.connected,
  invertSteer: () => els.invertSteer.checked,
});

function log(msg) {
  const line = `${new Date().toLocaleTimeString()}  ${msg}`;
  els.log.textContent = `${line}\n${els.log.textContent}`.slice(0, 6000);
}

function setHud(state, detail) {
  els.hudState.textContent = state;
  els.hudDetail.textContent = detail;
}

function setPill(el, ok, text) {
  el.dataset.ok = String(ok);
  el.textContent = text;
}

function updateCompassPill() {
  if (!compass.enabled) {
    setPill(els.compassPill, false, "Compass off");
    return;
  }
  if (!Number.isFinite(compass.heading)) {
    setPill(els.compassPill, false, "Compass…");
    return;
  }
  const acc =
    Number.isFinite(compass.accuracy) && compass.accuracy >= 0
      ? ` ±${Math.round(compass.accuracy)}°`
      : "";
  setPill(els.compassPill, true, `Hdg ${Math.round(compass.heading)}°${acc}`);
}

function updateButtons() {
  els.btnAlgo.disabled =
    !(ble.connected && camera.ready && compass.ready) || navRunning || navBusy;
}

function syncLoopSlider() {
  els.loopMsOut.textContent = els.loopMs.value;
}

function mapForwardCmd() {
  // Logical forward stays forward; this only compensates motor polarity.
  return els.invertDirections.checked ? "B" : "F";
}

function mapCommandForHardware(cmd, turn) {
  if (cmd === "F") return { cmd: mapForwardCmd(), turn };
  if (cmd === "L" || cmd === "R") {
    if (!els.invertSteer.checked) return { cmd, turn };
    return { cmd: cmd === "L" ? "R" : "L", turn };
  }
  if (cmd === "S") return { cmd, turn };
  return { cmd: "S", turn: 0 };
}

async function sendDrive(cmd, turn = 0) {
  if (!ble.connected) {
    log(`BLE skip (not connected): would send ${cmd}`);
    return "";
  }
  const mapped = mapCommandForHardware(cmd, turn);
  const payloadDry =
    mapped.cmd === "S" || mapped.cmd === "L" || mapped.cmd === "R"
      ? mapped.cmd
      : `${mapped.cmd}:${mapped.turn}`;
  if (els.dryRun.checked) {
    log(`DRY-RUN BLE ${payloadDry} (logical ${cmd})`);
    lastCommand = payloadDry;
    return payloadDry;
  }
  const payload = await ble.send(mapped.cmd, mapped.turn);
  lastCommand = payload;
  log(`BLE ${payload} (logical ${cmd})`);
  return payload;
}

function updateCvPill() {
  if (!els.cvPill) return;
  if (isOpenCvReady()) {
    setPill(els.cvPill, true, "OpenCV ready");
  } else if (isUsingLuminanceFallback()) {
    setPill(els.cvPill, false, "OpenCV fallback");
  } else {
    setPill(els.cvPill, false, "OpenCV…");
  }
}

async function buildDecision(sample) {
  if (isOpenCvReady()) {
    try {
      const result = await buildOpenCvDecision(sample);
      return result;
    } catch (e) {
      log(`OpenCV frame failed: ${e.message} — luminance this tick`);
    }
  }
  const metrics = estimateFreeSpace(sample);
  const decision = decideNavigation(metrics);
  return { metrics, decision, source: "luminance" };
}

async function tickNavLoop(sample) {
  if (!navRunning || navBusy) return;
  navBusy = true;
  updateButtons();
  try {
    const { metrics, decision, source } = await buildDecision(sample);
    const clearPct = Math.round(metrics.centerClear * 100);
    log(
      `decision ${decision.cmd} | ${decision.state} | ${decision.detail} | ` +
        `flow=${metrics.flowMag != null ? metrics.flowMag.toFixed(2) : "?"} ` +
        `H=${metrics.Hconf != null ? metrics.Hconf.toFixed(2) : "?"}`
    );
    await tts.speakWait(decision.speak || (decision.cmd === "F" ? "road clear" : "stopping"), {
      important: true,
      gapMs: 2000,
    });
    setHud(
      decision.state,
      `${decision.detail} | ${source || "vision"} | L ${metrics.leftClear.toFixed(2)} C ${metrics.centerClear.toFixed(2)} R ${metrics.rightClear.toFixed(2)} | hdg ${
        Number.isFinite(compass.heading) ? Math.round(compass.heading) : "?"
      }°`
    );
    camera.drawPhase1Overlay(metrics, decision);

    if (decision.cmd === "L" || decision.cmd === "R") {
      await tts.speakWait(decision.speak, { important: true });
      const target = TurnController.clampTarget(decision.targetDegrees || 18);
      setHud(decision.state, `compass turn ${decision.cmd} ${target}° (band 12–30)`);
      try {
        const result = await turnController.execute(decision.cmd, target);
        courseHeading = result.endHeading;
        setHud(
          "turn-done",
          `aim ${result.target}° got ${result.actual.toFixed(1)}° ${result.inRange ? "OK" : "out"} | hold ${Math.round(courseHeading)}°`
        );
        log(`Course hold set to ${courseHeading.toFixed(1)}° after turn`);
      } catch (err) {
        log(`Turn error: ${err.message}`);
        await tts.speakWait(`turn failed, ${err.message}`, { important: true });
        await sendDrive("S", 0);
      }
      await new Promise((r) => setTimeout(r, 350));
      return;
    }

    if (decision.cmd === "F") {
      // Lock course on first forward if we have never turned yet.
      if (courseHeading == null && Number.isFinite(compass.heading)) {
        courseHeading = compass.heading;
        log(`Course hold initialized at ${courseHeading.toFixed(1)}°`);
      }

      if (courseHeading != null && compass.ready) {
        const drift = Compass.delta(courseHeading, compass.heading);
        if (Math.abs(drift) >= DRIFT_THRESHOLD_DEG) {
          setHud("drift-fix", `drift ${drift.toFixed(0)}° from hold ${Math.round(courseHeading)}°`);
          try {
            const fix = await turnController.correctHeadingDrift(courseHeading, {
              thresholdDeg: DRIFT_THRESHOLD_DEG,
              maxNudgeDeg: 8,
            });
            if (fix?.endHeading != null) {
              // Keep original course; do not adopt drifted heading as new hold.
              setHud(
                "drift-fixed",
                `drift ${fix.cwDrift.toFixed(0)}° → ${fix.newDrift.toFixed(0)}° | hold ${Math.round(courseHeading)}°`
              );
            }
          } catch (err) {
            log(`Drift fix error: ${err.message}`);
          }
        }
      }

      if (performance.now() - lastForwardSpeakAt > 3500) {
        await tts.speakWait("creeping forward", { important: true });
        lastForwardSpeakAt = performance.now();
      }
      const payload = await sendDrive("F", 0);
      log(
        `FWD pulse ${payload} ${FORWARD_PULSE_MS}ms clear=${clearPct}% ` +
          `hold=${courseHeading != null ? courseHeading.toFixed(0) : "?"} ` +
          `hdg=${Number.isFinite(compass.heading) ? compass.heading.toFixed(0) : "?"}`
      );
      await new Promise((r) => setTimeout(r, FORWARD_PULSE_MS));
      await sendDrive("S", 0);
      await new Promise((r) => setTimeout(r, FORWARD_PAUSE_MS));
      return;
    }

    await sendDrive("S", 0);
    await tts.speakWait("stopping", { important: true });
  } finally {
    navBusy = false;
    updateButtons();
  }
}

async function enableCompass() {
  try {
    tts.unlock();
    setHud("compass", "requesting permission");
    await tts.speakWait("requesting compass permission", { important: true });
    await compass.requestPermission();
    updateCompassPill();
    els.btnCompass.textContent = "Re-enable compass";
    log(`Compass ready, heading ${compass.heading?.toFixed(1)}°`);
    await tts.speakWait(
      `compass ready, heading ${Math.round(compass.heading)} degrees`,
      { important: true }
    );
    setHud("compass", `heading ${Math.round(compass.heading)}°`);
  } catch (err) {
    updateCompassPill();
    setHud("error", `compass failed: ${err.message}`);
    log(`Compass error: ${err.message}`);
    await tts.speakWait(`compass failed, ${err.message}`, { important: true });
  }
  updateButtons();
}

async function startNavLoop() {
  if (!ble.connected || !camera.ready) return;
  if (!compass.ready) {
    tts.unlock();
    await tts.speakWait("enable the compass first", { important: true });
    setHud("need-compass", "enable compass before navigation");
    return;
  }
  tts.unlock();
  setHud("opencv", "loading OpenCV worker…");
  setPill(els.cvPill, false, "OpenCV loading");
  const cvBoot = await ensureOpenCvReady((msg) => {
    log(msg);
    setHud("opencv", msg);
  });
  updateCvPill();
  if (cvBoot.ok) {
    log("Vision: OpenCV optical flow (worker)");
  } else {
    log(`Vision: luminance fallback (${cvBoot.error || "OpenCV unavailable"})`);
  }

  navRunning = true;
  setPill(els.algoPill, true, "Algorithm on");
  setHud(
    "nav-loop",
    cvBoot.ok
      ? "OpenCV + compass navigation started"
      : "luminance + compass navigation started"
  );
  courseHeading = Number.isFinite(compass.heading) ? compass.heading : null;
  log("Navigation loop started (compass turns band 12–30°, short undershoot pulses)");
  await tts.speakWait(
    cvBoot.ok
      ? "navigation started with open c v. turns twelve to thirty degrees."
      : "navigation started with fallback vision. turns twelve to thirty degrees.",
    { important: true }
  );
  camera.startLoop();
  updateButtons();
}

async function stopNavLoop(reason = "stopped") {
  navRunning = false;
  setPill(els.algoPill, false, "Algorithm off");
  setHud("idle", reason);
  log(`Navigation loop stopped: ${reason}. Last payload: ${lastCommand}`);
  camera.stopLoop();
  try {
    await ble.stop();
    lastCommand = "S";
  } catch {
    // ignore
  }
  tts.speak(`navigation ${reason}`, { force: true });
  updateButtons();
}

async function startCamera() {
  try {
    await camera.start();
    setPill(els.camPill, true, "Camera on");
    els.btnCam.textContent = "Restart camera";
    camera.setIntervalMs(Number(els.loopMs.value));
    setHud("camera", "running; enable compass then start nav");
    log("Camera started");
    tts.speak("camera ready", { force: true });
  } catch (err) {
    setPill(els.camPill, false, "Camera off");
    setHud("error", `camera failed: ${err.message}`);
    log(`Camera error: ${err.message}`);
  }
  updateButtons();
}

async function stopCamera(reason = "camera stopped") {
  await stopNavLoop(reason);
  camera.stop();
  setPill(els.camPill, false, "Camera off");
  els.btnCam.textContent = "Start camera";
  updateButtons();
}

async function toggleBle() {
  try {
    if (ble.connected) {
      await ble.stop();
      await ble.disconnect();
      await stopCamera("bluetooth disconnected");
      setPill(els.blePill, false, "BLE off");
      els.btnBle.textContent = "Connect car";
      tts.speak("bluetooth disconnected", { force: true });
      return;
    }
    setHud("ble", "requesting device");
    await ble.connect();
    setPill(els.blePill, true, "BLE connected");
    els.btnBle.textContent = "Disconnect";
    log(`Connected BLE: ${ble.device?.name || "car"}`);
    tts.speak("car connected", { force: true });
  } catch (err) {
    setHud("error", `ble failed: ${err.message}`);
    log(`BLE error: ${err.message}`);
    tts.speak("bluetooth failed", { force: true });
  }
  updateButtons();
}

async function emergencyStop() {
  await stopNavLoop("emergency stop");
  try {
    await ble.stop();
  } catch {
    // ignore
  }
  setHud("safe-stop", "motors stopped");
  log("Emergency stop pressed");
  tts.speak("emergency stop", { force: true });
}

ble.onConnectionChange = (ok) => {
  setPill(els.blePill, ok, ok ? "BLE connected" : "BLE off");
  els.btnBle.textContent = ok ? "Disconnect" : "Connect car";
  if (!ok) {
    void stopCamera("bluetooth disconnected");
    setHud("idle", "bluetooth disconnected");
  }
  updateButtons();
};

compass.onReading(() => {
  updateCompassPill();
  updateButtons();
});

camera.onTick = ({ sample }) => {
  if (!navRunning || navBusy) return;
  void tickNavLoop(sample);
};

els.btnBle.addEventListener("click", () => {
  tts.unlock();
  void toggleBle();
});
els.btnCam.addEventListener("click", () => {
  tts.unlock();
  void startCamera();
});
els.btnCompass.addEventListener("click", () => void enableCompass());
els.btnAlgo.addEventListener("click", () => void startNavLoop());
els.btnStop.addEventListener("click", () => {
  tts.unlock();
  void emergencyStop();
});
els.ttsEnabled.addEventListener("change", () => tts.setEnabled(els.ttsEnabled.checked));
els.loopMs.addEventListener("input", () => {
  syncLoopSlider();
  camera.setIntervalMs(Number(els.loopMs.value));
});

window.addEventListener("pagehide", () => {
  void ble.stop();
  compass.stop();
});

syncLoopSlider();
tts.setEnabled(els.ttsEnabled.checked);
updateCompassPill();
updateCvPill();
if (els.appVersion) els.appVersion.textContent = "v0.4.1";
setHud("idle", "connect BLE, camera, and compass");
log("Apartment nav v0.4.1 — creep when parked; blocked always turns; BLE cmds logged.");

const btnNavTests = document.getElementById("btn-nav-tests");
if (btnNavTests) {
  btnNavTests.addEventListener("click", () => {
    const res = runNavDebugTests();
    log(`Debug tests ${res.passed}/${res.total} ${res.ok ? "PASS" : "FAIL"}`);
    for (const t of res.tests) {
      log(`  ${t.pass ? "ok" : "FAIL"} ${t.name} cmd=${t.cmd ?? ""} ${t.reason || ""}`);
    }
    setHud(res.ok ? "tests-pass" : "tests-fail", `${res.passed}/${res.total} debug tests`);
  });
}
