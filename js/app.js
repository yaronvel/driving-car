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
  invertDrive: document.getElementById("invert-drive"),
  invertSteer: document.getElementById("invert-steer"),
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
  camFlipV: document.getElementById("cam-flipv"),
  autoOrient: document.getElementById("auto-orient"),
  btnRotate: document.getElementById("btn-rotate"),
};

let following = false;
/** Sticks for the whole camera session after first sighting (not cleared on Stop). */
let seenBodyOnce = false;
let lastSeenAt = 0;
let lastPayload = "";
let lastSendAt = 0;
let modelLoading = false;
let lastHudDetail = "";
let searchPulseTimer = 0;
let lastDecisionState = "";

const SEND_INTERVAL_MS = 220;
const LOST_GRACE_MS = 700;
const SEARCH_PULSE_MS = 280;

function log(msg) {
  const line = `${new Date().toLocaleTimeString()}  ${msg}`;
  els.log.textContent = `${line}\n${els.log.textContent}`.slice(0, 3500);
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

/** Speak + log meaningful status changes so you can hear them from afar. */
function announce(state, detail, speakText, opts = {}) {
  const changed = detail !== lastHudDetail;
  if (changed || opts.force) {
    setHud(state, detail);
    lastHudDetail = detail;
    if (changed || opts.force) log(`${state}: ${detail}`);
  }
  tts.speak(speakText || detail, opts);
}

const INVERT_DRIVE_KEY = "followme.invertDrive";
const INVERT_STEER_KEY = "followme.invertSteer";

function loadDriveFixes() {
  const savedDrive = localStorage.getItem(INVERT_DRIVE_KEY);
  // Default ON: this chassis moves backward on firmware "F".
  els.invertDrive.checked = savedDrive === null ? true : savedDrive === "1";
  const savedSteer = localStorage.getItem(INVERT_STEER_KEY);
  // Default ON: camera/steering left-right is reversed on this mount.
  els.invertSteer.checked = savedSteer === null ? true : savedSteer === "1";
}

function saveDriveFixes() {
  localStorage.setItem(INVERT_DRIVE_KEY, els.invertDrive.checked ? "1" : "0");
  localStorage.setItem(INVERT_STEER_KEY, els.invertSteer.checked ? "1" : "0");
}

function clearBodyMemory() {
  seenBodyOnce = false;
  lastSeenAt = 0;
  stopSearchPulse();
}

function stopSearchPulse() {
  clearInterval(searchPulseTimer);
  searchPulseTimer = 0;
}

/** Keep spinning right while follow is on, body was seen before, and it's been lost. */
function startSearchPulse() {
  if (searchPulseTimer) return;
  searchPulseTimer = setInterval(() => {
    if (!following || !ble.connected || !els.driveEnabled.checked) return;
    if (!seenBodyOnce) return;
    if (lastSeenAt && performance.now() - lastSeenAt < LOST_GRACE_MS) return;
    // Independent of vision tick — keeps the firmware lease alive while searching.
    const cmd = mapDriveCommand("R");
    void ble
      .send(cmd, 0)
      .then(() => {
        lastPayload = cmd;
        lastSendAt = performance.now();
        setHud("search-spin", "searching for you — spinning right");
        tts.speak("searching for you, turning right", {
          priority: "high",
          gapMs: 2800,
        });
      })
      .catch(() => {});
  }, SEARCH_PULSE_MS);
}

function noteBodySighting(person) {
  if (!person) return;
  seenBodyOnce = true;
  lastSeenAt = performance.now();
  stopSearchPulse();
}

function isBodyLost() {
  if (!seenBodyOnce) return false;
  if (lastSeenAt && performance.now() - lastSeenAt < LOST_GRACE_MS) return false;
  return true;
}

async function shutdownCamera(reason) {
  if (following) await stopFollow(reason);
  clearBodyMemory();
  vision.stopDetect();
  vision.stopCamera();
  setPill(els.camPill, false, "Camera off");
  els.btnCam.textContent = "Start camera";
  els.btnCam.disabled = false;
  updateRunButtons();
}

ble.onConnectionChange = (ok) => {
  setPill(els.blePill, ok, ok ? "BLE connected" : "BLE off");
  els.btnBle.textContent = ok ? "Disconnect" : "Connect car";
  if (!ok) {
    void shutdownCamera("bluetooth disconnected");
  }
  updateRunButtons();
};

async function toggleBle() {
  try {
    if (ble.connected) {
      await ble.stop();
      await ble.disconnect();
      await shutdownCamera("bluetooth disconnected");
      announce(
        "ble",
        "disconnected, camera stopped",
        "bluetooth disconnected, camera stopped",
        { force: true, priority: "high" }
      );
      return;
    }
    announce("ble", "requesting device", "connecting to car", { force: true });
    await ble.connect();
    announce("ble", `connected to ${ble.device?.name || "car"}`, "car connected", {
      force: true,
    });
  } catch (err) {
    announce("ble", `error: ${err.message}`, "bluetooth failed", { force: true });
  }
  updateRunButtons();
}

function syncMountControls() {
  els.camRotation.value = String(vision.rotation);
  els.camMirror.checked = vision.mirror;
  els.camFlipV.checked = vision.flipV;
  els.autoOrient.checked = vision.autoOrient;
}

function applyMountFromUi() {
  vision.setAutoOrient(els.autoOrient.checked);
  vision.setRotation(Number(els.camRotation.value));
  vision.setMirror(els.camMirror.checked);
  vision.setFlipV(els.camFlipV.checked);
  announce(
    "mount",
    vision.orientationLabel + (vision.autoOrient ? " (auto on)" : " (auto off)"),
    `orientation ${vision.orientationLabel}`,
    { force: true }
  );
}

vision.onStatus = (status) => {
  const priority = status.kind === "lock" ? "normal" : "low";
  announce(status.kind, status.text, status.text, { priority });
  if (status.kind === "lock") syncMountControls();
};

async function startCamera() {
  try {
    if (following) await stopFollow("camera restart");
    vision.stopDetect();

    announce("camera", "starting", "starting camera", {
      force: true,
      priority: "high",
    });

    if (!vision.stream) {
      await vision.startCamera();
    }

    setPill(els.camPill, true, "Camera on");
    els.btnCam.textContent = "Restart camera";
    els.btnCam.disabled = false;

    if (!vision.model && !modelLoading) {
      modelLoading = true;
      announce("vision", "loading pose model", "loading body pose model", {
        force: true,
        priority: "normal",
      });
      await vision.loadModel();
      modelLoading = false;
      announce(
        "vision",
        "ready — any body part is enough",
        "pose ready. any body part is enough",
        { force: true, priority: "normal" }
      );
    }

    // Every camera connect/restart: force a fresh orientation scan.
    vision.setAutoOrient(els.autoOrient.checked);
    vision.resetOrientationSession();
    syncMountControls();
    vision.onFrame = onVisionFrame;
    vision.startDetect();
    announce(
      "vision",
      vision.autoOrient
        ? "scanning orientations after camera connect"
        : `fixed orientation ${vision.orientationLabel}`,
      vision.autoOrient
        ? "camera connected, scanning orientations"
        : `using ${vision.orientationLabel}`,
      { force: true, priority: "low" }
    );
  } catch (err) {
    modelLoading = false;
    setPill(els.camPill, false, "Camera off");
    els.btnCam.textContent = "Start camera";
    announce("camera", `error: ${err.message}`, "camera failed", {
      force: true,
      priority: "high",
    });
  }
  updateRunButtons();
}

/** Wire-level command that makes the chassis move forward (never reverse). */
function physicalForwardCmd() {
  // Invert swaps which firmware letter drives toward the camera target.
  return els.invertDrive.checked ? "B" : "F";
}

/**
 * Only stop / forward / forward-arcs. Never send a reverse drive.
 * Intent "B" is treated as forward so the car cannot retreat.
 */
function mapDriveCommand(cmd) {
  if (cmd === "S") return "S";
  if (cmd === "L" || cmd === "R") {
    if (!els.invertSteer.checked) return cmd;
    return cmd === "L" ? "R" : "L";
  }
  // F, B, or anything else that means "go" → physical forward only.
  if (cmd === "F" || cmd === "B") return physicalForwardCmd();
  return "S";
}

function mapTurn(turn) {
  return els.invertSteer.checked ? -turn : turn;
}

function intentLabel(cmd, turn) {
  // Speak only forward / left / right.
  if (cmd === "S") return "stop";
  if ((cmd === "F" || cmd === "B") && turn === 0) return "forward";
  if ((cmd === "F" || cmd === "B") && turn < 0) return "left";
  if ((cmd === "F" || cmd === "B") && turn > 0) return "right";
  if (cmd === "L") return "left";
  if (cmd === "R") return "right";
  return "forward";
}

/** Human intent + raw BLE payload. Stop returns no speak text. */
function describeBleCommand(intentCmd, sentCmd, turn) {
  const raw =
    sentCmd === "S" || sentCmd === "L" || sentCmd === "R"
      ? sentCmd
      : `${sentCmd}:${turn}`;

  if (sentCmd === "S" || intentCmd === "S") {
    return { raw, speak: "" };
  }

  const intent = intentLabel(intentCmd === "B" ? "F" : intentCmd, turn);
  const turnSpeak = turn < 0 ? `minus ${-turn}` : String(turn);
  const payloadSpeak =
    sentCmd === "L" || sentCmd === "R"
      ? `payload ${sentCmd}`
      : `payload ${sentCmd} colon ${turnSpeak}`;
  return {
    raw,
    speak: `command ${intent}. ${payloadSpeak}`,
  };
}

function shouldSpeakMotion(decision, cmdSpeak) {
  if (!cmdSpeak) return false;
  if (decision.state === "forward") return false; // no TTS for forward
  if (decision.cmd === "S") return false;
  return true;
}

async function applyDecision(decision) {
  const intentCmd = decision.cmd === "B" ? "F" : decision.cmd;
  const cmd = mapDriveCommand(intentCmd);
  const turn = mapTurn(decision.turn);
  const { raw, speak: cmdSpeak } = describeBleCommand(intentCmd, cmd, turn);
  const detail = `${decision.detail} → BLE ${raw}`;
  const isStop = cmd === "S" || intentCmd === "S";
  lastDecisionState = decision.state;

  const driving =
    following && !isStop && decision.state !== "hold" && decision.state !== "searching";
  vision.setActiveTracking(following && (driving || decision.state === "search-spin"));

  if (decision.state === "search-spin") {
    startSearchPulse();
  } else if (decision.state !== "hold") {
    stopSearchPulse();
  }

  if (!els.driveEnabled.checked || !ble.connected) {
    setHud(decision.state, detail);
    if (shouldSpeakMotion(decision, decision.speak || cmdSpeak)) {
      announce(decision.state, detail, decision.speak || cmdSpeak, {
        priority: "high",
        gapMs: decision.state === "search-spin" ? 2800 : 2200,
      });
    } else {
      log(`${decision.state}: ${detail}`);
    }
    return;
  }

  const now = performance.now();
  if (raw === lastPayload && now - lastSendAt < SEND_INTERVAL_MS) {
    setHud(decision.state, detail);
    return;
  }

  try {
    await ble.send(cmd, turn);
    lastPayload = raw;
    lastSendAt = now;
    setHud(decision.state, detail);
    if (shouldSpeakMotion(decision, decision.speak || cmdSpeak)) {
      announce(decision.state, detail, decision.speak || cmdSpeak, {
        priority: "high",
        gapMs: decision.state === "search-spin" ? 2800 : 2200,
      });
    } else {
      log(`${decision.state}: ${detail}`);
    }
  } catch (err) {
    announce("error", `send failed: ${err.message}`, "send failed", {
      force: true,
    });
    stopFollow("send failed");
  }
}

function onVisionFrame(person) {
  // Remember any sighting for this camera session (preview or follow).
  if (person) {
    noteBodySighting(person);
  }

  if (!following) {
    vision.setActiveTracking(false); // look ~every 1s while idle
    if (!person) {
      if (seenBodyOnce && isBodyLost()) {
        announce(
          "preview",
          "had body before — start follow to spin-search",
          "I lost you. start follow to search",
          { gapMs: 4000, priority: "normal" }
        );
      } else if (!seenBodyOnce) {
        announce("preview", "no body part yet", "no body part yet", {
          gapMs: 4000,
        });
      }
    } else {
      const detail = `${person.parts}, ${person.pointCount} points, size ${Math.round(person.heightRatio * 100)}%`;
      announce("preview", detail, `I see ${person.parts}`, { gapMs: 2500 });
    }
    return;
  }

  const lost = !person && isBodyLost();
  if (lost) startSearchPulse();
  else if (person) stopSearchPulse();

  const decision = decideFollow(person, settings(), {
    seenBodyOnce,
    lost,
  });
  void applyDecision(decision);
}

async function startFollow() {
  if (!ble.connected || !vision.ready) return;
  following = true;
  if (vision.lastPerson) noteBodySighting(vision.lastPerson);
  lastPayload = "";
  setPill(els.runPill, true, "Following");
  updateRunButtons();
  vision.setActiveTracking(true);
  announce(
    "follow",
    seenBodyOnce
      ? "started — will spin-search if I lose you"
      : "started — looking for you",
    seenBodyOnce
      ? "follow started. I will search if I lose you"
      : "follow started",
    { force: true, priority: "high" }
  );
  vision.onFrame = onVisionFrame;
  vision.startDetect();
  if (seenBodyOnce && isBodyLost()) startSearchPulse();
}

async function stopFollow(reason = "idle") {
  if (!following && reason === "idle") {
    await ble.stop();
    return;
  }
  following = false;
  stopSearchPulse();
  vision.setActiveTracking(false);
  // Keep seenBodyOnce — memory lasts until camera/BT disconnect.
  vision.onFrame = onVisionFrame;
  setPill(els.runPill, false, "Stopped");
  updateRunButtons();
  setHud("idle", reason);
  log(`follow: ${reason}`);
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

els.invertDrive.addEventListener("change", () => {
  lastPayload = "";
  saveDriveFixes();
  announce(
    "drive",
    els.invertDrive.checked ? "motor polarity inverted" : "motor polarity normal",
    els.invertDrive.checked ? "motor invert on" : "motor invert off",
    { force: true, priority: "high" }
  );
});

els.invertSteer.addEventListener("change", () => {
  lastPayload = "";
  saveDriveFixes();
  announce(
    "drive",
    els.invertSteer.checked ? "left/right inverted" : "left/right normal",
    els.invertSteer.checked ? "steer invert on" : "steer invert off",
    { force: true, priority: "high" }
  );
});

els.camRotation.addEventListener("change", applyMountFromUi);
els.camMirror.addEventListener("change", applyMountFromUi);
els.camFlipV.addEventListener("change", applyMountFromUi);
els.autoOrient.addEventListener("change", applyMountFromUi);
els.btnRotate.addEventListener("click", () => {
  els.autoOrient.checked = false;
  vision.setAutoOrient(false);
  const deg = vision.cycleRotation();
  els.camRotation.value = String(deg);
  announce("mount", `${deg} degrees`, `${deg} degrees`, { force: true });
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
loadDriveFixes();
tts.setEnabled(els.ttsEnabled.checked);
announce(
  "idle",
  "connect car, start camera, then start follow",
  "ready",
  { force: true }
);

if (!navigator.bluetooth) {
  log("Warning: Web Bluetooth missing (need Chrome/Edge on Android + HTTPS).");
}
