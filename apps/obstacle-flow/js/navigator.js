/**
 * Autonomous navigation state machine.
 * Never auto-reverse. CLEAR requires positive evidence.
 */

export const NavState = {
  STOPPED: "STOPPED",
  INITIALIZING: "INITIALIZING",
  FORWARD: "FORWARD",
  TURN_LEFT: "TURN_LEFT",
  TURN_RIGHT: "TURN_RIGHT",
  WAIT_FOR_RELIABLE_VISION: "WAIT_FOR_RELIABLE_VISION",
  EMERGENCY_STOP: "EMERGENCY_STOP",
};

export class Navigator {
  constructor() {
    this.state = NavState.STOPPED;
    this.reason = "stop";
    this.lastCmd = "S";
    this.lastSide = "none";
    this.turnCount = 0;
    this.hysteresisUntil = 0;
    this.emergency = false;
    this.floorInitDone = false;
  }

  reset() {
    this.state = NavState.STOPPED;
    this.reason = "reset";
    this.lastCmd = "S";
    this.emergency = false;
  }

  emergencyStop(reason) {
    this.emergency = true;
    this.state = NavState.EMERGENCY_STOP;
    this.reason = reason || "Emergency stop";
    this.lastCmd = "S";
    return { cmd: "S", state: this.state, reason: this.reason };
  }

  clearEmergency() {
    this.emergency = false;
    this.state = NavState.STOPPED;
    this.reason = "ready";
  }

  startInit() {
    this.emergency = false;
    this.state = NavState.INITIALIZING;
    this.reason = "Floor init — walk/move slowly forward";
    this.floorInitDone = false;
  }

  markFloorReady() {
    this.floorInitDone = true;
    this.state = NavState.WAIT_FOR_RELIABLE_VISION;
    this.reason = "Floor model ready — waiting for motion";
  }

  /**
   * @param {object} input
   */
  step(input) {
    if (this.emergency || this.state === NavState.EMERGENCY_STOP) {
      return { cmd: "S", state: this.state, reason: this.reason };
    }

    const {
      suggestion,
      Hconf,
      translating,
      floorVisible,
      stale,
      visionFailed,
      minTtc,
      motorsEnabled,
    } = input;

    if (stale) return this.emergencyStop("Stale frames");
    if (visionFailed) return this.emergencyStop("Vision failure");
    if (minTtc != null && minTtc < 0.7) {
      return this.emergencyStop(`Near collision TTC=${minTtc.toFixed(1)}`);
    }

    // Floor init must run even if geometric floor fraction is low (common when
    // car-mount pitch is still set while pointing a handheld camera at the floor).
    if (this.state === NavState.INITIALIZING) {
      if (Hconf >= 0.35 && translating) {
        this.markFloorReady();
      } else {
        this.reason = translating
          ? `Floor init… Hconf=${(Hconf ?? 0).toFixed(2)} (need ~0.35)`
          : "Floor init — walk slowly forward so features move";
      }
      this.lastCmd = "S";
      return { cmd: "S", state: this.state, reason: this.reason };
    }

    if (!floorVisible) {
      this.state = NavState.WAIT_FOR_RELIABLE_VISION;
      this.reason =
        "Calib pitch leaves little floor band — set Pitch negative for handheld (e.g. -20)";
      this.lastCmd = "S";
      return { cmd: "S", state: this.state, reason: this.reason };
    }

    if (!this.floorInitDone || Hconf < 0.35 || !translating) {
      this.state = NavState.WAIT_FOR_RELIABLE_VISION;
      this.reason = !translating
        ? "No motion — optical flow inconclusive"
        : "Vision unreliable";
      this.lastCmd = "S";
      return { cmd: "S", state: this.state, reason: this.reason };
    }

    if (!motorsEnabled) {
      this.state = NavState.STOPPED;
      this.reason = `debug: ${suggestion?.reason || ""}`.trim();
      this.lastCmd = "S";
      return { cmd: "S", state: this.state, reason: this.reason, suggested: suggestion?.cmd };
    }

    const now = performance.now();
    let cmd = suggestion?.cmd || "S";

    // Hysteresis: avoid L/R oscillation
    if ((cmd === "L" || cmd === "R") && now < this.hysteresisUntil) {
      if (this.lastSide && this.lastSide !== "none" && suggestion?.side !== this.lastSide) {
        cmd = "S";
        this.reason = "Hysteresis — anti-chatter";
        this.state = NavState.WAIT_FOR_RELIABLE_VISION;
        this.lastCmd = "S";
        return { cmd: "S", state: this.state, reason: this.reason };
      }
    }

    if (cmd === "F") {
      this.state = NavState.FORWARD;
      this.reason = suggestion.reason;
      this.lastSide = "center";
    } else if (cmd === "L") {
      this.state = NavState.TURN_LEFT;
      this.reason = suggestion.reason;
      this.lastSide = "left";
      this.hysteresisUntil = now + 900;
      this.turnCount += 1;
    } else if (cmd === "R") {
      this.state = NavState.TURN_RIGHT;
      this.reason = suggestion.reason;
      this.lastSide = "right";
      this.hysteresisUntil = now + 900;
      this.turnCount += 1;
    } else {
      this.state = NavState.WAIT_FOR_RELIABLE_VISION;
      this.reason = suggestion?.reason || "stop";
    }

    this.lastCmd = cmd;
    return { cmd, state: this.state, reason: this.reason };
  }

  get turning() {
    return this.state === NavState.TURN_LEFT || this.state === NavState.TURN_RIGHT;
  }
}
