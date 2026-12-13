import { CarBle } from "./ble.js";
import { Compass } from "./compass.js";
import { ShortTts } from "./tts.js";

const ble = new CarBle();
const compass = new Compass();
const tts = new ShortTts();

const FIX_PULSE_MS = 28;
const FIX_SETTLE_MS = 220;
const LEARN_KEY = "straight-drive-ms-per-deg-v1";

const els = {
  blePill: document.getElementById("ble-pill"),
  compassPill: document.getElementById("compass-pill"),
  runPill: document.getElementById("run-pill"),
  btnBle: document.getElementById("btn-ble"),
  btnCompass: document.getElementById("btn-compass"),
  btnGo: document.getElementById("btn-go"),
  btnStop: document.getElementById("btn-stop"),
  hudState: document.getElementById("hud-state"),
  hudDetail: document.getElementById("hud-detail"),
  hdgBig: document.getElementById("hdg-big"),
  hdgSub: document.getElementById("hdg-sub"),
  log: document.getElementById("log"),
  ttsEnabled: document.getElementById("tts-enabled"),
  invertDirections: document.getElementById("invert-directions"),
  invertSteer: document.getElementById("invert-steer"),
  fwdMs: document.getElementById("fwd-ms"),
  fwdMsOut: document.getElementById("fwd-ms-out"),
  pauseMs: document.getElementById("pause-ms"),
  pauseMsOut: document.getElementById("pause-ms-out"),
  driftDeg: document.getElementById("drift-deg"),
  driftDegOut: document.getElementById("drift-deg-out"),
};

let running = false;
let courseHeading = null;
let msPerDeg = { L: 3.5, R: 3.5 };

try {
  const raw = localStorage.getItem(LEARN_KEY);
  if (raw) {
    const data = JSON.parse(raw);
    if (data?.L > 0.8 && data?.R > 0.8) {
      msPerDeg.L = data.L;
      msPerDeg.R = data.R;
    }
  }
} catch {
  // ignore
}

function saveLearn() {
  try {
    localStorage.setItem(LEARN_KEY, JSON.stringify(msPerDeg));
  } catch {
    // ignore
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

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

function updateCompassUi() {
  if (!compass.enabled) {
    setPill(els.compassPill, false, "Compass off");
    els.hdgBig.textContent = "—°";
    els.hdgSub.textContent = "enable compass";
    return;
  }
  if (!Number.isFinite(compass.heading)) {
    setPill(els.compassPill, false, "Compass…");
    els.hdgBig.textContent = "…";
    els.hdgSub.textContent = "waiting for heading";
    return;
  }
  const h = Math.round(compass.heading);
  els.hdgBig.textContent = `${h}°`;
  if (running && courseHeading != null) {
    const drift = Compass.delta(courseHeading, compass.heading);
    els.hdgSub.textContent = `hold ${Math.round(courseHeading)}° · drift ${drift >= 0 ? "+" : ""}${drift.toFixed(0)}°`;
    setPill(els.compassPill, true, `Hdg ${h}°`);
  } else {
    els.hdgSub.textContent = "compass ready";
    setPill(els.compassPill, true, `Hdg ${h}°`);
  }
}

function updateButtons() {
  els.btnGo.disabled = !(ble.connected && compass.ready) || running;
}

function syncSliders() {
  els.fwdMsOut.textContent = els.fwdMs.value;
  els.pauseMsOut.textContent = els.pauseMs.value;
  els.driftDegOut.textContent = els.driftDeg.value;
}

function mapForwardCmd() {
  return els.invertDirections.checked ? "B" : "F";
}

function mapSteer(cmd) {
  if (!els.invertSteer.checked) return cmd;
  return cmd === "L" ? "R" : "L";
}

async function send(cmd, turn = 0) {
  if (!ble.connected) return "";
  let c = cmd;
  if (c === "F") c = mapForwardCmd();
  if (c === "L" || c === "R") c = mapSteer(c);
  if (c === "S" || c === "L" || c === "R") {
    return ble.send(c, 0);
  }
  return ble.send(c, turn);
}

async function stopMotors() {
  try {
    await ble.stop();
  } catch {
    // ignore
  }
}

async function shortFix(dir, wantDeg) {
  const rate = msPerDeg[dir] || 3.5;
  const pulseMs = Math.max(
    FIX_PULSE_MS,
    Math.min(70, Math.round(wantDeg * rate * 0.7))
  );
  const before = await compass.getHeading();
  await send(dir, 0);
  await sleep(Math.max(20, pulseMs - 35));
  await stopMotors();
  await sleep(FIX_SETTLE_MS);
  const after = await compass.getHeading();
  const cw = Compass.delta(before, after);
  const moved = Math.abs(cw);
  if (moved > 0.8) {
    msPerDeg[dir] = Math.max(1, Math.min(25, msPerDeg[dir] * 0.55 + (pulseMs / moved) * 0.45));
    saveLearn();
  }
  return { pulseMs, cw, moved };
}

async function driveLoop() {
  while (running && ble.connected) {
    updateCompassUi();
    if (!Number.isFinite(courseHeading) || !compass.ready) {
      await sleep(200);
      continue;
    }

    const hdg = await compass.getHeading();
    const drift = Compass.delta(courseHeading, hdg);
    const threshold = Number(els.driftDeg.value) || 7;

    if (Math.abs(drift) >= threshold) {
      // Veered right (cw+) → fix left; veered left → fix right.
      const dir = drift > 0 ? "L" : "R";
      const want = Math.min(Math.abs(drift), 8);
      setHud("fix", `drift ${drift.toFixed(0)}° · ${dir}`);
      tts.say(dir === "L" ? "fix left" : "fix right", 900);
      log(`FIX ${dir} drift=${drift.toFixed(1)}° want≈${want.toFixed(0)}°`);
      try {
        const result = await shortFix(dir, want);
        const after = await compass.getHeading();
        const newDrift = Compass.delta(courseHeading, after);
        log(
          `FIX done pulse=${result.pulseMs}ms cw=${result.cw.toFixed(1)} newDrift=${newDrift.toFixed(1)}°`
        );
        setHud("hold", `drift ${newDrift.toFixed(0)}° · hold ${Math.round(courseHeading)}°`);
      } catch (err) {
        log(`FIX error: ${err.message}`);
        tts.say("fix failed", 1500);
      }
      continue;
    }

    setHud("forward", `hold ${Math.round(courseHeading)}° · drift ${drift.toFixed(0)}°`);
    const fwdMs = Number(els.fwdMs.value) || 180;
    const pauseMs = Number(els.pauseMs.value) || 350;
    try {
      await send("F", 0);
      await sleep(fwdMs);
      await stopMotors();
      await sleep(pauseMs);
    } catch (err) {
      log(`FWD error: ${err.message}`);
      tts.say("drive failed", 1500);
      break;
    }
  }

  await stopMotors();
  running = false;
  setPill(els.runPill, false, "Stopped");
  updateButtons();
  if (!ble.connected) {
    setHud("idle", "bluetooth disconnected");
  }
}

async function startDrive() {
  if (running) return;
  if (!ble.connected || !compass.ready) {
    tts.say("not ready", 800);
    return;
  }
  tts.unlock();
  courseHeading = await compass.getHeading();
  running = true;
  setPill(els.runPill, true, "Driving");
  setHud("hold", `holding ${Math.round(courseHeading)}°`);
  tts.say(`hold ${Math.round(courseHeading)}`, 600);
  log(`START hold=${courseHeading.toFixed(1)}° threshold=${els.driftDeg.value}°`);
  updateButtons();
  updateCompassUi();
  void driveLoop();
}

async function stopDrive() {
  const was = running;
  running = false;
  await stopMotors();
  setPill(els.runPill, false, "Stopped");
  setHud("idle", was ? "stopped" : "idle");
  if (was) tts.say("stop", 500);
  log("STOP");
  updateButtons();
  updateCompassUi();
}

async function toggleBle() {
  tts.unlock();
  try {
    if (ble.connected) {
      await stopDrive();
      await ble.disconnect();
      setPill(els.blePill, false, "BLE off");
      els.btnBle.textContent = "Connect car";
      tts.say("disconnected", 800);
      return;
    }
    setHud("ble", "pick car");
    await ble.connect();
    setPill(els.blePill, true, "BLE connected");
    els.btnBle.textContent = "Disconnect";
    tts.say("connected", 800);
    log(`BLE ${ble.device?.name || "car"}`);
  } catch (err) {
    setHud("error", err.message);
    log(`BLE error: ${err.message}`);
    tts.say("ble failed", 1000);
  }
  updateButtons();
}

async function enableCompass() {
  tts.unlock();
  try {
    setHud("compass", "allow compass");
    await compass.requestPermission();
    updateCompassUi();
    els.btnCompass.textContent = "Re-enable compass";
    tts.say(`heading ${Math.round(compass.heading)}`, 800);
    setHud("compass", `heading ${Math.round(compass.heading)}°`);
    log(`Compass ready ${compass.heading.toFixed(1)}°`);
  } catch (err) {
    updateCompassUi();
    setHud("error", err.message);
    log(`Compass error: ${err.message}`);
    tts.say("compass failed", 1000);
  }
  updateButtons();
}

ble.onConnectionChange = (ok) => {
  setPill(els.blePill, ok, ok ? "BLE connected" : "BLE off");
  els.btnBle.textContent = ok ? "Disconnect" : "Connect car";
  if (!ok) void stopDrive();
  updateButtons();
};

compass.onReading(() => {
  updateCompassUi();
  updateButtons();
});

els.btnBle.addEventListener("click", () => void toggleBle());
els.btnCompass.addEventListener("click", () => void enableCompass());
els.btnGo.addEventListener("click", () => void startDrive());
els.btnStop.addEventListener("click", () => {
  tts.unlock();
  void stopDrive();
});
els.ttsEnabled.addEventListener("change", () => tts.setEnabled(els.ttsEnabled.checked));
els.fwdMs.addEventListener("input", syncSliders);
els.pauseMs.addEventListener("input", syncSliders);
els.driftDeg.addEventListener("input", syncSliders);

window.addEventListener("pagehide", () => {
  running = false;
  void ble.stop();
  compass.stop();
});

syncSliders();
tts.setEnabled(els.ttsEnabled.checked);
updateCompassUi();
updateButtons();
setHud("idle", "connect BLE and compass, then move forward");
log("Straight Drive ready. Slow forward + compass hold, fix if drift > threshold.");
