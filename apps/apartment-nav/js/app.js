import { CarBle } from "./ble.js";
import { DebugTts } from "./tts.js";
import { CameraPreview } from "./camera.js";

const ble = new CarBle();
const tts = new DebugTts();
const camera = new CameraPreview(
  document.getElementById("camera"),
  document.getElementById("overlay")
);

const els = {
  blePill: document.getElementById("ble-pill"),
  camPill: document.getElementById("cam-pill"),
  algoPill: document.getElementById("algo-pill"),
  btnBle: document.getElementById("btn-ble"),
  btnCam: document.getElementById("btn-cam"),
  btnAlgo: document.getElementById("btn-algo"),
  btnStop: document.getElementById("btn-stop"),
  hudState: document.getElementById("hud-state"),
  hudDetail: document.getElementById("hud-detail"),
  log: document.getElementById("log"),
  ttsEnabled: document.getElementById("tts-enabled"),
  dryRun: document.getElementById("dry-run"),
  loopMs: document.getElementById("loop-ms"),
  loopMsOut: document.getElementById("loop-ms-out"),
};

let navRunning = false;
let lastCommand = "S";

function log(msg) {
  const line = `${new Date().toLocaleTimeString()}  ${msg}`;
  els.log.textContent = `${line}\n${els.log.textContent}`.slice(0, 4000);
}

function setHud(state, detail) {
  els.hudState.textContent = state;
  els.hudDetail.textContent = detail;
}

function setPill(el, ok, text) {
  el.dataset.ok = String(ok);
  el.textContent = text;
}

function updateButtons() {
  els.btnAlgo.disabled = !(ble.connected && camera.ready) || navRunning;
}

function syncLoopSlider() {
  els.loopMsOut.textContent = els.loopMs.value;
}

function describePhase0Decision() {
  // Placeholder for Phase 1 wall/body perception.
  // We keep command at Stop in Phase 0 for safe integration validation.
  return {
    state: "phase0-loop",
    detail: "camera heartbeat ok; perception placeholder active",
    cmd: "S",
    turn: 0,
    speak: "phase zero heartbeat",
  };
}

async function sendDrive(cmd, turn = 0) {
  if (!ble.connected) return;
  if (els.dryRun.checked) {
    log(`DRY-RUN BLE ${cmd}${cmd === "F" || cmd === "B" ? `:${turn}` : ""}`);
    return;
  }
  const payload = await ble.send(cmd, turn);
  lastCommand = payload;
}

async function tickNavLoop() {
  if (!navRunning) return;
  const decision = describePhase0Decision();
  setHud(decision.state, decision.detail);
  await sendDrive(decision.cmd, decision.turn);
}

async function startNavLoop() {
  if (!ble.connected || !camera.ready) return;
  navRunning = true;
  setPill(els.algoPill, true, "Algorithm on");
  setHud("phase0-loop", "started; waiting for Phase 1 perception");
  log("Navigation loop started (Phase 0 scaffold)");
  tts.speak("phase zero started", { force: true });
  camera.startLoop();
  updateButtons();
}

async function stopNavLoop(reason = "stopped") {
  navRunning = false;
  setPill(els.algoPill, false, "Algorithm off");
  setHud("idle", reason);
  log(`Navigation loop stopped: ${reason}`);
  camera.stopLoop();
  try {
    await ble.stop();
    lastCommand = "S";
  } catch {
    // ignore
  }
  updateButtons();
}

async function startCamera() {
  try {
    await camera.start();
    setPill(els.camPill, true, "Camera on");
    els.btnCam.textContent = "Restart camera";
    camera.setIntervalMs(Number(els.loopMs.value));
    setHud("camera", "running; ready for nav loop");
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

camera.onTick = () => {
  if (!navRunning) return;
  void tickNavLoop();
};

els.btnBle.addEventListener("click", () => void toggleBle());
els.btnCam.addEventListener("click", () => void startCamera());
els.btnAlgo.addEventListener("click", () => void startNavLoop());
els.btnStop.addEventListener("click", () => void emergencyStop());
els.ttsEnabled.addEventListener("change", () => tts.setEnabled(els.ttsEnabled.checked));
els.loopMs.addEventListener("input", () => {
  syncLoopSlider();
  camera.setIntervalMs(Number(els.loopMs.value));
});

window.addEventListener("pagehide", () => {
  void ble.stop();
});

syncLoopSlider();
tts.setEnabled(els.ttsEnabled.checked);
setHud("idle", "connect BLE and start camera");
log("Phase 0 scaffold ready. Current app does BLE, camera loop, TTS, and safety stop.");
