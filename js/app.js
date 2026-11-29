import { CarBle } from "./ble.js";
import { DebugTts } from "./tts.js";
import { PersonVision } from "./vision.js";
import { decideFollow } from "./control.js";

const ble = new CarBle();
const tts = new DebugTts();
const vision = new PersonVision(
  document.getElementById("camera"),
  document.getElementById("overlay")
);

const els = {
  blePill: document.getElementById("ble-pill"),
  camPill: document.getElementById("cam-pill"),
  runPill: document.getElementById("run-pill"),
  btnBle: document.getElementById("btn-ble"),
  btnCam: document.getElementById("btn-cam"),
  btnRun: document.getElementById("btn-run"),
  btnStop: document.getElementById("btn-stop"),
  hudState: document.getElementById("hud-state"),
  hudDetail: document.getElementById("hud-detail"),
  log: document.getElementById("log"),
  ttsEnabled: document.getElementById("tts-enabled"),
  driveEnabled: document.getElementById("drive-enabled"),
  maxTurn: document.getElementById("max-turn"),
  maxTurnOut: document.getElementById("max-turn-out"),
  deadzone: document.getElementById("deadzone"),
  deadzoneOut: document.getElementById("deadzone-out"),
  tooClose: document.getElementById("too-close"),
  tooCloseOut: document.getElementById("too-close-out"),
  minHeight: document.getElementById("min-height"),
  minHeightOut: document.getElementById("min-height-out"),
  camRotation: document.getElementById("cam-rotation"),
  camMirror: document.getElementById("cam-mirror"),
  btnRotate: document.getElementById("btn-rotate"),
};

let following = false;
let lastPayload = "";
let lastSendAt = 0;
let modelLoading = false;

const SEND_INTERVAL_MS = 200; // firmware lease is 550ms

function log(msg) {
  const line = `${new Date().toLocaleTimeString()}  ${msg}`;
  els.log.textContent = `${line}\n${els.log.textContent}`.slice(0, 4000);
}

function setPill(el, ok, text) {
  el.dataset.ok = String(ok);
  el.textContent = text;
}

function settings() {
  return {
    maxTurn: Number(els.maxTurn.value),
    deadzone: Number(els.deadzone.value),
    tooClose: Number(els.tooClose.value) / 100,
    minHeight: Number(els.minHeight.value) / 100,
  };
}

function syncOutputs() {
  els.maxTurnOut.textContent = els.maxTurn.value;
  els.deadzoneOut.textContent = els.deadzone.value;
  els.tooCloseOut.textContent = els.tooClose.value;
  els.minHeightOut.textContent = els.minHeight.value;
}

function updateRunButtons() {
  els.btnRun.disabled = !(ble.connected && vision.ready) || following;
  els.btnStop.disabled = !following;
}

function setHud(state, detail) {
  els.hudState.textContent = state;
  els.hudDetail.textContent = detail;
}

ble.onConnectionChange = (ok) => {
  setPill(els.blePill, ok, ok ? "BLE connected" : "BLE off");
  els.btnBle.textContent = ok ? "Disconnect" : "Connect car";
  if (!ok && following) stopFollow("bluetooth disconnected");
  updateRunButtons();
};

async function toggleBle() {
  try {
    if (ble.connected) {
      await ble.stop();
      await ble.disconnect();
      log("BLE disconnected");
      return;
    }
    log("Requesting Bluetooth device…");
    tts.speak("connecting to car", { force: true });
    await ble.connect();
    log(`Connected to ${ble.device?.name || "car"}`);
    tts.speak("car connected", { force: true });
  } catch (err) {
    log(`BLE error: ${err.message}`);
    tts.speak("bluetooth failed", { force: true });
  }
  updateRunButtons();
}

function syncMountControls() {
  els.camRotation.value = String(vision.rotation);
  els.camMirror.checked = vision.mirror;
}

function applyMountFromUi() {
  vision.setRotation(Number(els.camRotation.value));
  vision.setMirror(els.camMirror.checked);
  log(`Mount correction: ${vision.rotation}°${vision.mirror ? ", mirrored" : ""}`);
}

async function startCamera() {
  try {
    log("Starting camera…");
    await vision.startCamera();
    setPill(els.camPill, true, "Camera on");
    els.btnCam.textContent = "Camera ready";
    els.btnCam.disabled = true;
    log("Camera started");

    if (!vision.model && !modelLoading) {
      modelLoading = true;
      log("Loading body pose model (legs count — first load can take a bit)…");
      tts.speak("loading body pose model", { force: true });
      await vision.loadModel();
      modelLoading = false;
      log("Pose model ready (hips/knees/ankles are enough)");
      tts.speak("pose ready", { force: true });
    }

    // Preview runs even before follow, so you can fix mount orientation first.
    vision.onFrame = onVisionFrame;
    vision.startDetect();
    log(
      `Mount ${vision.rotation}° — rotate until legs/body look upright; orange dots = lower body`
    );
    tts.speak("rotate until your legs look upright", { force: true });
  } catch (err) {
    modelLoading = false;
    setPill(els.camPill, false, "Camera off");
    log(`Camera error: ${err.message}`);
    tts.speak("camera failed", { force: true });
  }
  updateRunButtons();
}

async function applyDecision(decision) {
  setHud(decision.state, decision.detail);
  tts.speak(decision.speak);

  if (!els.driveEnabled.checked || !ble.connected) return;

  const now = performance.now();
  const payload =
    decision.cmd === "S" ? "S" : `${decision.cmd}:${decision.turn}`;
  if (payload === lastPayload && now - lastSendAt < SEND_INTERVAL_MS) return;

  try {
    await ble.send(decision.cmd, decision.turn);
    lastPayload = payload;
    lastSendAt = now;
  } catch (err) {
    log(`Send failed: ${err.message}`);
    stopFollow("send failed");
  }
}

function onVisionFrame(person) {
  if (!following) {
    if (!person) {
      setHud("preview", "no body/legs — try another mount orientation");
    } else {
      setHud(
        "preview",
        `${person.parts} · ${person.pointCount} pts · size ${Math.round(person.heightRatio * 100)}%`
      );
    }
    return;
  }
  const decision = decideFollow(person, settings());
  void applyDecision(decision);
}

async function startFollow() {
  if (!ble.connected || !vision.ready) return;
  following = true;
  lastPayload = "";
  setPill(els.runPill, true, "Following");
  updateRunButtons();
  log("Follow started (careful mode)");
  tts.speak("starting follow mode", { force: true });
  vision.onFrame = onVisionFrame;
  vision.startDetect();
}

async function stopFollow(reason = "stopped") {
  if (!following && reason === "stopped") {
    await ble.stop();
    return;
  }
  following = false;
  // Keep camera preview/detection running for mount tuning.
  vision.onFrame = onVisionFrame;
  setPill(els.runPill, false, "Stopped");
  setHud("idle", reason);
  updateRunButtons();
  log(`Follow stopped: ${reason}`);
  tts.speak("stopped", { force: true });
  try {
    await ble.stop();
  } catch {
    /* ignore */
  }
}

els.btnBle.addEventListener("click", () => void toggleBle());
els.btnCam.addEventListener("click", () => void startCamera());
els.btnRun.addEventListener("click", () => void startFollow());
els.btnStop.addEventListener("click", () => void stopFollow("manual stop"));

els.ttsEnabled.addEventListener("change", () => {
  tts.setEnabled(els.ttsEnabled.checked);
});

els.camRotation.addEventListener("change", applyMountFromUi);
els.camMirror.addEventListener("change", applyMountFromUi);
els.btnRotate.addEventListener("click", () => {
  const deg = vision.cycleRotation();
  els.camRotation.value = String(deg);
  log(`Mount correction: ${deg}°`);
  tts.speak(`${deg} degrees`, { force: true });
});

for (const input of [els.maxTurn, els.deadzone, els.tooClose, els.minHeight]) {
  input.addEventListener("input", syncOutputs);
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden && following) void stopFollow("page hidden");
});

window.addEventListener("pagehide", () => {
  void ble.stop();
});

syncOutputs();
syncMountControls();
tts.setEnabled(els.ttsEnabled.checked);
log("Ready. Use Chrome on Android. Connect car → start camera → fix mount orientation → start follow.");
setHud("idle", "connect BLE, then start");

if (!navigator.bluetooth) {
  log("Warning: Web Bluetooth missing (need Chrome/Edge on Android + HTTPS).");
}
