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
    this.reason = "עצור";
    this.lastCmd = "S";
    this.lastSide = "none";
    this.turnCount = 0;
    this.hysteresisUntil = 0;
    this.emergency = false;
    this.floorInitDone = false;
  }

  reset() {
    this.state = NavState.STOPPED;
    this.reason = "איפוס";
    this.lastCmd = "S";
    this.emergency = false;
  }

  emergencyStop(reason) {
    this.emergency = true;
    this.state = NavState.EMERGENCY_STOP;
    this.reason = reason || "עצירת חירום";
    this.lastCmd = "S";
    return { cmd: "S", state: this.state, reason: this.reason };
  }

  clearEmergency() {
    this.emergency = false;
    this.state = NavState.STOPPED;
    this.reason = "מוכן";
  }

  startInit() {
    this.emergency = false;
    this.state = NavState.INITIALIZING;
    this.reason = "אתחול רצפה — לך/הזז לאט קדימה";
    this.floorInitDone = false;
  }

  markFloorReady() {
    this.floorInitDone = true;
    this.state = NavState.WAIT_FOR_RELIABLE_VISION;
    this.reason = "מודל רצפה מוכן — ממתין לתנועה";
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

    if (stale) return this.emergencyStop("פריימים ישנים");
    if (visionFailed) return this.emergencyStop("כשל ראייה");
    if (minTtc != null && minTtc < 0.7) {
      return this.emergencyStop(`התנגשות קרובה TTC=${minTtc.toFixed(1)}`);
    }
    if (!floorVisible) {
      this.state = NavState.WAIT_FOR_RELIABLE_VISION;
      this.reason = "אין מספיק רצפה בתמונה - יש להטות את המצלמה כלפי מטה";
      this.lastCmd = "S";
      return { cmd: "S", state: this.state, reason: this.reason };
    }

    if (this.state === NavState.INITIALIZING) {
      if (Hconf >= 0.4 && translating) {
        this.markFloorReady();
      }
      this.lastCmd = "S";
      return { cmd: "S", state: this.state, reason: this.reason };
    }

    if (!this.floorInitDone || Hconf < 0.35 || !translating) {
      this.state = NavState.WAIT_FOR_RELIABLE_VISION;
      this.reason = !translating
        ? "אין תנועה — זרימה אופטית לא קובעת"
        : "ראייה לא אמינה";
      this.lastCmd = "S";
      return { cmd: "S", state: this.state, reason: this.reason };
    }

    if (!motorsEnabled) {
      this.state = NavState.STOPPED;
      this.reason = `דיבאג: ${suggestion?.reason || ""}`.trim();
      this.lastCmd = "S";
      return { cmd: "S", state: this.state, reason: this.reason, suggested: suggestion?.cmd };
    }

    const now = performance.now();
    let cmd = suggestion?.cmd || "S";

    // Hysteresis: avoid L/R oscillation
    if ((cmd === "L" || cmd === "R") && now < this.hysteresisUntil) {
      if (this.lastSide && this.lastSide !== "none" && suggestion?.side !== this.lastSide) {
        cmd = "S";
        this.reason = "היסטרזיס — מניעת נדנוד";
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
      this.reason = suggestion?.reason || "עצירה";
    }

    this.lastCmd = cmd;
    return { cmd, state: this.state, reason: this.reason };
  }

  get turning() {
    return this.state === NavState.TURN_LEFT || this.state === NavState.TURN_RIGHT;
  }
}
