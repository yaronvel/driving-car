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
  loopMs: document.getElementById("loop-ms"),
  loopMsOut: document.getElementById("loop-ms-out"),
};

let navRunning = false;
let lastCommand = "S";
let lastDecisionSpeak = "";
let lastDecisionAt = 0;
let lastSpinAt = 0;

/** Keep wall-detection decisions as L/R, but pulse them slowly. */
const SPIN_NUDGE_MS = 70;
const SPIN_PERIOD_MS = 950;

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
}

function mapForwardCmd() {
  // Logical forward stays forward; this only compensates motor polarity.
  return els.invertDirections.checked ? "B" : "F";
}

function mapCommandForHardware(cmd, turn) {
  let mappedCmd = cmd;
  let mappedTurn = turn;
  if (els.invertSteer?.checked) {
    if (mappedCmd === "L") mappedCmd = "R";
    else if (mappedCmd === "R") mappedCmd = "L";
    mappedTurn = -mappedTurn;
  }
  if (mappedCmd === "F") return { cmd: mapForwardCmd(), turn: mappedTurn };
  if (mappedCmd === "L" || mappedCmd === "R" || mappedCmd === "S") {
    return { cmd: mappedCmd, turn: 0 };
  }
  return { cmd: "S", turn: 0 };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function sendDrive(cmd, turn = 0) {
  if (!ble.connected) return "";
  const mapped = mapCommandForHardware(cmd, turn);

  // Slow left/right: short nudge, then coast stopped until next period.
  if (mapped.cmd === "L" || mapped.cmd === "R") {
    const now = performance.now();
    if (now - lastSpinAt < SPIN_PERIOD_MS) {
      if (els.dryRun.checked) {
        lastCommand = "S";
        return "S";
      }
      await ble.send("S");
      lastCommand = "S";
      return "S";
    }
    lastSpinAt = now;
    if (els.dryRun.checked) {
      log(`DRY-RUN BLE slow-turn nudge ${mapped.cmd}`);
      lastCommand = mapped.cmd;
      return mapped.cmd;
    }
    await ble.send(mapped.cmd);
    await sleep(SPIN_NUDGE_MS);
    if (ble.connected) await ble.send("S");
    lastCommand = mapped.cmd;
    return mapped.cmd;
  }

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
  const mode = els.dryRun.checked ? "dry run, not sending motors" : "sending motors";
  const sentence = `${decision.speak}. ${mode}. payload ${payload}`;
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

async function tickNavLoop(sample) {
  if (!navRunning) return;
  const { metrics, decision } = buildDecision(sample);
  const payload = await sendDrive(decision.cmd, decision.turn);
  setHud(
    decision.state,
    `${decision.detail} | L ${metrics.leftClear.toFixed(2)} C ${metrics.centerClear.toFixed(2)} R ${metrics.rightClear.toFixed(2)}`
  );
  camera.drawPhase1Overlay(metrics, decision);
  if (payload) speakDecision(decision, payload);
}

async function startNavLoop() {
  if (!ble.connected || !camera.ready) return;
  navRunning = true;
  setPill(els.algoPill, true, "Algorithm on");
  const mode = els.dryRun.checked
    ? "dry run — motors will NOT move"
    : "live — sending motor commands over BLE";
  setHud("phase1-loop", `camera navigation started (${mode})`);
  log(`Navigation loop started (Phase 1). ${mode}`);
  tts.speak(
    els.dryRun.checked
      ? "phase one started in dry run. motors will not move"
      : "phase one started. sending motor commands",
    { force: true }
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
  updateButtons();
}

async function startCamera() {
  try {
    await camera.start();
    setPill(els.camPill, true, "Camera on");
    els.btnCam.textContent = "Restart camera";
    camera.setIntervalMs(Number(els.loopMs.value));
    setHud("camera", "running; ready for phase one navigation");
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

camera.onTick = ({ sample }) => {
  if (!navRunning) return;
  void tickNavLoop(sample);
};

els.btnBle.addEventListener("click", () => void toggleBle());
els.btnCam.addEventListener("click", () => void startCamera());
els.btnAlgo.addEventListener("click", () => void startNavLoop());
els.btnStop.addEventListener("click", () => void emergencyStop());
els.ttsEnabled.addEventListener("change", () => tts.setEnabled(els.ttsEnabled.checked));
els.invertSteer?.addEventListener("change", () => {
  tts.speak(
    els.invertSteer.checked ? "left right inverted" : "left right normal",
    { force: true }
  );
});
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
log("Phase 1 v0.2.3: restored 0.2.0 wall detection; slow L/R nudges; invert left/right available.");
