import { CarBle } from "./ble.js";
import { DebugTts } from "./tts.js";
import { CameraPreview } from "./camera.js";
import { Compass } from "./compass.js";
import { TurnController } from "./turnController.js";
import { decideNavigation, estimateFreeSpace } from "./perception.js";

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
let lastScanSpeakAt = 0;

const FORWARD_PULSE_MS = 180;
const FORWARD_PAUSE_MS = 420;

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
  if (!ble.connected) return "";
  const mapped = mapCommandForHardware(cmd, turn);
  if (els.dryRun.checked) {
    const payloadDry =
      mapped.cmd === "S" || mapped.cmd === "L" || mapped.cmd === "R"
        ? mapped.cmd
        : `${mapped.cmd}:${mapped.turn}`;
    log(`DRY-RUN BLE ${payloadDry}`);
    lastCommand = payloadDry;
    return payloadDry;
  }
  const payload = await ble.send(mapped.cmd, mapped.turn);
  lastCommand = payload;
  return payload;
}

function buildDecision(sample) {
  const metrics = estimateFreeSpace(sample);
  const decision = decideNavigation(metrics);
  return { metrics, decision };
}

async function tickNavLoop(sample) {
  if (!navRunning || navBusy) return;
  navBusy = true;
  updateButtons();
  try {
    const now = performance.now();
    const { metrics, decision } = buildDecision(sample);
    const clearPct = Math.round(metrics.centerClear * 100);
    await tts.speakWait(
      `checking road ahead. center clear ${clearPct} percent`,
      { important: true, gapMs: 2200 }
    );
    if (now - lastScanSpeakAt > 9000) {
      await tts.speakWait(
        `left ${Math.round(metrics.leftClear * 100)}, center ${clearPct}, right ${Math.round(metrics.rightClear * 100)}`,
        { important: true }
      );
      lastScanSpeakAt = now;
    }
    setHud(
      decision.state,
      `${decision.detail} | L ${metrics.leftClear.toFixed(2)} C ${metrics.centerClear.toFixed(2)} R ${metrics.rightClear.toFixed(2)} | hdg ${
        Number.isFinite(compass.heading) ? Math.round(compass.heading) : "?"
      }°`
    );
    camera.drawPhase1Overlay(metrics, decision);

    if (decision.cmd === "L" || decision.cmd === "R") {
      await tts.speakWait(
        `road ahead only ${clearPct} percent clear. ${decision.speak}`,
        { important: true }
      );
      const target = TurnController.clampTarget(decision.targetDegrees || 18);
      setHud(decision.state, `compass turn ${decision.cmd} ${target}°`);
      try {
        const result = await turnController.execute(decision.cmd, target);
        setHud(
          "turn-done",
          `wanted ${result.target}° got ${result.actual.toFixed(1)}° | hdg ${Math.round(result.endHeading)}°`
        );
      } catch (err) {
        log(`Turn error: ${err.message}`);
        await tts.speakWait(`turn failed, ${err.message}`, { important: true });
        await sendDrive("S", 0);
      }
      // Brief pause so the next perception sample is after the turn settled.
      await new Promise((r) => setTimeout(r, 350));
      return;
    }

    if (decision.cmd === "F") {
      await tts.speakWait(
        `road ahead is clear, about ${clearPct} percent. creeping forward slowly`,
        { important: true }
      );
      lastForwardSpeakAt = performance.now();
      const payload = await sendDrive("F", 0);
      log(`FWD pulse ${payload} ${FORWARD_PULSE_MS}ms`);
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
  navRunning = true;
  setPill(els.algoPill, true, "Algorithm on");
  setHud("phase1-loop", "compass-guided navigation started");
  log("Navigation loop started (compass turns 12–25°)");
  log(
    "Clear check: lower image band (~near floor in view), center third. Not a meter distance — dark/edge pixels count as blocked; forward if centerClear ≥ 0.33."
  );
  await tts.speakWait(
    "navigation started. turns twelve to twenty five degrees. forward is slow. I will keep talking.",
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
setHud("idle", "connect BLE, camera, and compass");
log("Phase 1 ready. Compass-guided turns target 12–25° with on-the-fly learning.");
