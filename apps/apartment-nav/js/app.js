import { CarBle } from "./ble.js";
import { DebugTts } from "./tts.js";
import { CameraPreview } from "./camera.js";
import { decideNavigation, estimateFreeSpace } from "./perception.js";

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
  invertDirections: document.getElementById("invert-directions"),
  invertSteer: document.getElementById("invert-steer"),
  maxTurn: document.getElementById("max-turn"),
  maxTurnOut: document.getElementById("max-turn-out"),
  loopMs: document.getElementById("loop-ms"),
  loopMsOut: document.getElementById("loop-ms-out"),
};

let navRunning = false;
let lastCommand = "S";
let lastDecisionSpeak = "";
let lastDecisionAt = 0;

function log(msg) {
  const line = `${new Date().toLocaleTimeString()}  ${msg}`;
  els.log.textContent = `${line}\n${els.log.textContent}`.slice(0, 5000);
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
  els.maxTurnOut.textContent = els.maxTurn.value;
}

function mapForwardCmd() {
  // Logical forward stays forward; this only compensates motor polarity.
  return els.invertDirections.checked ? "B" : "F";
}

function mapCommandForHardware(cmd, turn) {
  let mappedCmd = cmd;
  let mappedTurn = turn;

  if (els.invertSteer.checked) {
    if (mappedCmd === "L") mappedCmd = "R";
    else if (mappedCmd === "R") mappedCmd = "L";
    mappedTurn = -mappedTurn;
  }

  // Cap gradual arcs so obstacle turns stay slow.
  const maxTurn = Number(els.maxTurn.value) || 35;
  if (mappedTurn > maxTurn) mappedTurn = maxTurn;
  if (mappedTurn < -maxTurn) mappedTurn = -maxTurn;

  if (mappedCmd === "F") return { cmd: mapForwardCmd(), turn: mappedTurn };
  if (mappedCmd === "L" || mappedCmd === "R" || mappedCmd === "S") {
    return { cmd: mappedCmd, turn: 0 };
  }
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

function speakDecision(decision, payload) {
  const sentence = `${decision.speak}. payload ${payload}`;
  const now = performance.now();
  const changed = sentence !== lastDecisionSpeak;
  if (changed || now - lastDecisionAt > 1500) {
    tts.speak(sentence, { gapMs: 500 });
    lastDecisionSpeak = sentence;
    lastDecisionAt = now;
  }
}

function buildDecision(sample) {
  const metrics = estimateFreeSpace(sample);
  const decision = decideNavigation(metrics);
  return { metrics, decision };
}

function renderPerception(sample, drive = false) {
  const { metrics, decision } = buildDecision(sample);
  camera.drawPhase1Overlay(metrics, decision);
  setHud(
    drive ? decision.state : "preview",
    `${decision.detail} | L ${(metrics.leftClear * 100).toFixed(0)}% C ${(metrics.centerClear * 100).toFixed(0)}% R ${(metrics.rightClear * 100).toFixed(0)}%`
  );
  return { metrics, decision };
}

async function tickNavLoop(sample) {
  if (!navRunning) return;
  const { decision } = renderPerception(sample, true);
  const payload = await sendDrive(decision.cmd, decision.turn);
  if (payload) speakDecision(decision, payload);
}

async function startNavLoop() {
  if (!ble.connected || !camera.ready) return;
  navRunning = true;
  setPill(els.algoPill, true, "Algorithm on");
  setHud("phase1-loop", "camera navigation started");
  log("Navigation loop started (Phase 1)");
  tts.speak("phase one navigation started", { force: true });
  if (!camera.running) camera.startLoop();
  updateButtons();
}

async function stopNavLoop(reason = "stopped") {
  navRunning = false;
  setPill(els.algoPill, false, "Algorithm off");
  setHud("preview", reason);
  log(`Navigation loop stopped: ${reason}. Last payload: ${lastCommand}`);
  // Keep camera perception preview running if camera is still on.
  if (!camera.ready) camera.stopLoop();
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
    // Always run perception preview so walls/free-space are visible before driving.
    camera.startLoop();
    setHud("camera", "perception preview on — green=floor, red=wall/obstacle");
    log("Camera started with free-space preview");
    tts.speak("camera ready. green is floor, red is wall", { force: true });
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

camera.onTick = ({ sample }) => {
  if (navRunning) {
    void tickNavLoop(sample);
    return;
  }
  // Preview-only perception while camera is on.
  if (camera.ready && sample) renderPerception(sample, false);
};

els.btnBle.addEventListener("click", () => void toggleBle());
els.btnCam.addEventListener("click", () => void startCamera());
els.btnAlgo.addEventListener("click", () => void startNavLoop());
els.btnStop.addEventListener("click", () => void emergencyStop());
els.ttsEnabled.addEventListener("change", () => tts.setEnabled(els.ttsEnabled.checked));
els.invertSteer.addEventListener("change", () => {
  tts.speak(
    els.invertSteer.checked ? "left right inverted" : "left right normal",
    { force: true }
  );
});
els.maxTurn.addEventListener("input", syncLoopSlider);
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
log("Phase 1 ready. Gradual F:turn arcs for obstacles; invert left/right available.");
