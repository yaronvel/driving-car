/**
 * Closed-loop L/R turns using phone compass.
 *
 * Strategy: always undershoot with very short pulses, then creep until
 * progress is inside the acceptable band [12°, 30°]. If above 30°, turn
 * back with short pulses until back inside the band.
 */

const STORAGE_KEY = "apartment-nav-turn-learn-v4";
const RANGE_MIN = 12;
const RANGE_MAX = 30;
/** Soft center of the band — we creep toward this but stop anywhere in-range. */
const RANGE_AIM = 18;

const MIN_PULSE_MS = 22;
const MAX_PULSE_MS = 70;
const BLE_STOP_LAG_MS = 35;
/** Hard cap per pulse — always undershoot. */
const MAX_DEG_PER_PULSE = 4;

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function compassDelta(fromDeg, toDeg) {
  let d = toDeg - fromDeg;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

export class TurnController {
  constructor({
    compass,
    sendDrive,
    stopDrive,
    speak,
    speakWait,
    log,
    isDryRun,
    isAlive,
    invertSteer,
  }) {
    this.compass = compass;
    this.sendDrive = sendDrive;
    this.stopDrive = stopDrive;
    this.speak = speak;
    this.speakWait =
      speakWait ||
      ((text, opts) => {
        this.speak(text, opts);
        return Promise.resolve();
      });
    this.log = log;
    this.isDryRun = isDryRun;
    this.isAlive = isAlive;
    this.invertSteer = invertSteer || (() => false);

    this.msPerDeg = { L: 3.5, R: 3.5 };
    this.load();
  }

  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data?.msPerDeg?.L > 0.5 && data?.msPerDeg?.R > 0.5) {
        this.msPerDeg.L = clamp(data.msPerDeg.L, 1.0, 25);
        this.msPerDeg.R = clamp(data.msPerDeg.R, 1.0, 25);
      }
    } catch {
      // ignore
    }
  }

  save() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ msPerDeg: this.msPerDeg, at: Date.now() })
      );
    } catch {
      // ignore
    }
  }

  static get rangeMin() {
    return RANGE_MIN;
  }

  static get rangeMax() {
    return RANGE_MAX;
  }

  static clampTarget(deg) {
    // Preferred aim point inside the band (perception may pass 12–30).
    if (!Number.isFinite(deg)) return RANGE_AIM;
    return clamp(Math.round(deg), RANGE_MIN, RANGE_MAX);
  }

  static inRange(progressAbs) {
    return progressAbs >= RANGE_MIN && progressAbs <= RANGE_MAX;
  }

  async _pulse(dir, sleepMs) {
    const wait = Math.max(MIN_PULSE_MS, Math.round(sleepMs) - BLE_STOP_LAG_MS);
    await this.sendDrive(dir, 0);
    await sleep(wait);
    await this.stopDrive();
    await sleep(25);
    await this.stopDrive();
    await sleep(260);
  }

  progressToward(side, startHeading, nowHeading, senseClockwiseForSide) {
    const cw = compassDelta(startHeading, nowHeading);
    return senseClockwiseForSide ? cw : -cw;
  }

  /**
   * Very short motor nudge toward reducing clockwise drift (positive cwDrift
   * means we veered right → nudge left). Used while creeping forward.
   */
  async correctHeadingDrift(courseHeading, opts = {}) {
    const threshold = opts.thresholdDeg ?? 7;
    const maxNudge = opts.maxNudgeDeg ?? 8;
    if (!this.compass.ready || this.isDryRun()) return null;

    const now = await this.compass.getHeading();
    const cwDrift = compassDelta(courseHeading, now);
    if (Math.abs(cwDrift) < threshold) return { cwDrift, corrected: false };

    // Veered right (cw+) → pulse left; veered left → pulse right.
    const dir = cwDrift > 0 ? "L" : "R";
    const want = Math.min(Math.abs(cwDrift), maxNudge);
    let pulseMs = clamp(Math.round(want * this.msPerDeg[dir] * 0.55), MIN_PULSE_MS, MAX_PULSE_MS);

    await this.speakWait(
      `heading drifted ${Math.abs(cwDrift).toFixed(0)} degrees, short ${dir === "L" ? "left" : "right"} fix`,
      { important: true }
    );

    const before = await this.compass.getHeading();
    await this._pulse(dir, pulseMs);
    const after = await this.compass.getHeading();
    const newDrift = compassDelta(courseHeading, after);
    this.log(
      `DRIFT fix ${dir} ${pulseMs}ms cw ${cwDrift.toFixed(1)}→${newDrift.toFixed(1)} ` +
        `(course ${courseHeading.toFixed(1)})`
    );
    await this.speakWait(
      `drift now ${Math.abs(newDrift).toFixed(0)} degrees`,
      { important: true }
    );
    return { cwDrift, newDrift, corrected: true, endHeading: after };
  }

  /**
   * @param {"L"|"R"} side logical turn
   * @param {number} targetDeg preferred aim inside 12–30 (still success if anywhere in band)
   */
  async execute(side, targetDeg) {
    const aim = TurnController.clampTarget(targetDeg);
    if (side !== "L" && side !== "R") {
      throw new Error(`invalid turn side ${side}`);
    }

    if (!this.compass.ready) {
      await this.speakWait("cannot turn, compass not ready", { important: true });
      throw new Error("compass not ready");
    }

    const startHeading = await this.compass.getHeading();
    await this.speakWait(
      `turning ${side === "L" ? "left" : "right"}, aim ${aim}, accept ${RANGE_MIN} to ${RANGE_MAX}`,
      { important: true }
    );
    this.log(
      `TURN start ${side} aim=${aim}° band=${RANGE_MIN}-${RANGE_MAX} hdg=${startHeading.toFixed(1)} ms/°=${this.msPerDeg[side].toFixed(2)}`
    );

    if (this.isDryRun()) {
      await this.speakWait("dry run, skipping motors", { important: true });
      await this.speakWait("saw", { important: true });
      return {
        side,
        target: aim,
        actual: 0,
        startHeading,
        endHeading: startHeading,
        dryRun: true,
        inRange: false,
      };
    }

    let senseClockwiseForSide = null;
    const maxPulses = 14;
    let lastProgress = 0;

    for (let pulse = 0; pulse < maxPulses; pulse += 1) {
      if (!this.isAlive()) break;

      const headingNow = await this.compass.getHeading();
      let progress =
        senseClockwiseForSide == null
          ? 0
          : this.progressToward(side, startHeading, headingNow, senseClockwiseForSide);

      // Done when inside the acceptable band — even after an overshoot correction.
      if (senseClockwiseForSide != null && TurnController.inRange(progress)) {
        await this.speakWait(
          `in range at ${progress.toFixed(0)} degrees`,
          { important: true }
        );
        break;
      }

      const overHigh = senseClockwiseForSide != null && progress > RANGE_MAX;
      const underLow = senseClockwiseForSide == null || progress < RANGE_MIN;
      // Need more of `side` if below band (or unknown); turn back if above band.
      const needMoreOfSide = !overHigh && underLow;
      const correcting = overHigh;
      const dir = needMoreOfSide ? side : side === "L" ? "R" : "L";

      // How much to attempt this pulse (always capped to a tiny undershoot step).
      let gap;
      if (correcting) {
        // Pull back toward the top of the band, not past it.
        gap = Math.max(2, progress - RANGE_MAX + 1);
      } else if (senseClockwiseForSide == null) {
        gap = 3;
      } else {
        // Undershoot: creep toward soft aim, never the full remaining gap.
        gap = Math.max(0, aim - progress) * 0.45;
        if (progress < RANGE_MIN) gap = Math.max(gap, RANGE_MIN - progress);
      }

      let aimDeg = Math.min(gap, MAX_DEG_PER_PULSE);
      if (pulse === 0) aimDeg = Math.min(aimDeg, 3);
      if (correcting) aimDeg = Math.min(aimDeg, 3);
      // Always leave headroom below RANGE_MAX while climbing.
      if (!correcting && senseClockwiseForSide != null) {
        const room = Math.max(0, RANGE_MAX - 2 - progress);
        aimDeg = Math.min(aimDeg, room);
        if (aimDeg < 1.2 && progress < RANGE_MIN) aimDeg = 1.5; // still below band
      }

      let pulseMs = aimDeg * this.msPerDeg[dir];
      if (correcting) pulseMs *= 0.6;
      else pulseMs *= 0.75; // intentional undershoot
      pulseMs = clamp(Math.round(pulseMs), MIN_PULSE_MS, MAX_PULSE_MS);

      await this.speakWait(
        correcting
          ? `above ${RANGE_MAX}, short turn back`
          : `short pulse, now ${progress.toFixed(0)}`,
        { important: true }
      );

      const before = await this.compass.getHeading();
      await this._pulse(dir, pulseMs);
      const after = await this.compass.getHeading();
      const cwPulse = compassDelta(before, after);

      if (senseClockwiseForSide == null && Math.abs(cwPulse) > 1.0) {
        senseClockwiseForSide = dir === side ? cwPulse > 0 : cwPulse < 0;
        this.log(
          `TURN compass sense: ${side} → ${senseClockwiseForSide ? "clockwise" : "counter-clockwise"}`
        );
      }

      progress =
        senseClockwiseForSide == null
          ? lastProgress
          : this.progressToward(side, startHeading, after, senseClockwiseForSide);

      let senseClockwiseForDir = senseClockwiseForSide;
      if (dir !== side && senseClockwiseForSide != null) {
        senseClockwiseForDir = !senseClockwiseForSide;
      }
      const movedTowardDir =
        senseClockwiseForDir == null
          ? Math.abs(cwPulse)
          : senseClockwiseForDir
            ? cwPulse
            : -cwPulse;
      const effectiveSleep = Math.max(MIN_PULSE_MS, pulseMs - BLE_STOP_LAG_MS);
      if (movedTowardDir > 0.8) {
        const observed = effectiveSleep / movedTowardDir;
        this.msPerDeg[dir] = clamp(this.msPerDeg[dir] * 0.5 + observed * 0.5, 1.0, 25);
        this.save();
      } else if (Math.abs(cwPulse) < 0.35) {
        this.msPerDeg[dir] = clamp(this.msPerDeg[dir] * 1.12, 1.0, 25);
        this.save();
      }

      if (correcting && progress > lastProgress + 1.5 && senseClockwiseForSide != null) {
        await this.speakWait("correction wrong way, flipping sense", { important: true });
        senseClockwiseForSide = !senseClockwiseForSide;
        progress = this.progressToward(side, startHeading, after, senseClockwiseForSide);
      }

      lastProgress = progress;
      const inBand = TurnController.inRange(progress);
      this.log(
        `TURN pulse#${pulse + 1} ${dir}${correcting ? " (back)" : ""} ${pulseMs}ms ` +
          `progress=${progress.toFixed(1)} band=${inBand ? "OK" : "no"} ` +
          `ms/° L=${this.msPerDeg.L.toFixed(2)} R=${this.msPerDeg.R.toFixed(2)}`
      );

      if (inBand) {
        await this.speakWait(`in range at ${progress.toFixed(0)} degrees`, { important: true });
        break;
      }
    }

    await this.stopDrive();
    const endHeading = await this.compass.getHeading();
    const finalProgress =
      senseClockwiseForSide == null
        ? 0
        : this.progressToward(side, startHeading, endHeading, senseClockwiseForSide);
    const ok = TurnController.inRange(finalProgress);

    await this.speakWait("saw", { important: true });
    await this.speakWait(
      ok
        ? `turn complete, ${finalProgress.toFixed(0)} degrees, in range`
        : `turn complete, ${finalProgress.toFixed(0)} degrees, out of range`,
      { important: true }
    );
    this.log(
      `TURN done ${side} aim=${aim}° actual=${finalProgress.toFixed(1)}° inRange=${ok} ` +
        `${startHeading.toFixed(1)}→${endHeading.toFixed(1)}`
    );

    return {
      side,
      target: aim,
      actual: finalProgress,
      startHeading,
      endHeading,
      dryRun: false,
      inRange: ok,
    };
  }
}
