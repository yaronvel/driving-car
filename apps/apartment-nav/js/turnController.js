/**
 * Closed-loop L/R turns using phone compass.
 * Targets 12–25°, corrects overshoot, learns ms/degree on the fly.
 *
 * Progress is always measured from the turn's start heading (not summed
 * pulse estimates). Overshoot ⇒ command the opposite side until error shrinks.
 */

const STORAGE_KEY = "apartment-nav-turn-learn-v3";
const MIN_TARGET = 12;
const MAX_TARGET = 25;
const DEFAULT_TARGET = 18;

const MIN_PULSE_MS = 25;
const MAX_PULSE_MS = 180;
/** Stop write still takes time on BLE; shorten the sleep a bit. */
const BLE_STOP_LAG_MS = 40;
const MAX_DEG_PER_PULSE = 8;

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

    this.msPerDeg = { L: 4, R: 4 };
    this.load();
  }

  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data?.msPerDeg?.L > 0.5 && data?.msPerDeg?.R > 0.5) {
        this.msPerDeg.L = clamp(data.msPerDeg.L, 1.2, 40);
        this.msPerDeg.R = clamp(data.msPerDeg.R, 1.2, 40);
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

  static clampTarget(deg) {
    if (!Number.isFinite(deg)) return DEFAULT_TARGET;
    return clamp(Math.round(deg), MIN_TARGET, MAX_TARGET);
  }

  async _pulse(dir, sleepMs) {
    const wait = Math.max(MIN_PULSE_MS, Math.round(sleepMs) - BLE_STOP_LAG_MS);
    await this.sendDrive(dir, 0);
    await sleep(wait);
    await this.stopDrive();
    await sleep(30);
    await this.stopDrive();
    await sleep(280);
  }

  /**
   * Signed degrees moved toward `side` since startHeading.
   * Positive = has turned that way (using live compass polarity sense).
   */
  progressToward(side, startHeading, nowHeading, senseClockwiseForSide) {
    const cw = compassDelta(startHeading, nowHeading);
    return senseClockwiseForSide ? cw : -cw;
  }

  /**
   * @param {"L"|"R"} side logical turn
   * @param {number} targetDeg clamped 12–25
   */
  async execute(side, targetDeg) {
    const target = TurnController.clampTarget(targetDeg);
    if (side !== "L" && side !== "R") {
      throw new Error(`invalid turn side ${side}`);
    }

    if (!this.compass.ready) {
      await this.speakWait("cannot turn, compass not ready", { important: true });
      throw new Error("compass not ready");
    }

    const startHeading = await this.compass.getHeading();
    await this.speakWait(
      `calculating ${side === "L" ? "left" : "right"} turn of ${target} degrees. ` +
        `heading ${Math.round(startHeading)}. ` +
        `${this.msPerDeg[side].toFixed(1)} milliseconds per degree`,
      { important: true }
    );
    this.log(
      `TURN start ${side} target=${target}° heading=${startHeading.toFixed(1)} ms/°=${this.msPerDeg[side].toFixed(2)}`
    );

    if (this.isDryRun()) {
      await this.speakWait(`dry run, skipping motors. wanted ${target} degrees`, {
        important: true,
      });
      await this.speakWait("saw", { important: true });
      return {
        side,
        target,
        actual: 0,
        startHeading,
        endHeading: startHeading,
        dryRun: true,
      };
    }

    // Discover which compass direction `side` actually produces (after invert-steer mapping).
    // null until first pulse with clear motion.
    let senseClockwiseForSide = null;
    const maxPulses = 10;
    const doneEps = 2.5;
    let lastProgress = 0;

    for (let pulse = 0; pulse < maxPulses; pulse += 1) {
      if (!this.isAlive()) break;

      const nowHeading = await this.compass.getHeading();
      let progress =
        senseClockwiseForSide == null
          ? 0
          : this.progressToward(side, startHeading, nowHeading, senseClockwiseForSide);
      let error = target - progress; // >0 need more of `side`, <0 overshot → turn back

      if (senseClockwiseForSide != null && Math.abs(error) < doneEps) break;

      // Pick motor direction from the signed error — never from a running sum of pulses.
      const needMoreOfSide = senseClockwiseForSide == null || error > 0;
      const dir = needMoreOfSide ? side : side === "L" ? "R" : "L";
      const correcting = senseClockwiseForSide != null && error < 0;
      const wantMag = senseClockwiseForSide == null ? 6 : Math.abs(error);

      let aimDeg = Math.min(wantMag, MAX_DEG_PER_PULSE);
      if (pulse === 0 || senseClockwiseForSide == null) aimDeg = Math.min(aimDeg, 5);
      if (correcting) aimDeg = Math.min(aimDeg, 4);

      let pulseMs = aimDeg * this.msPerDeg[dir];
      if (correcting) pulseMs *= 0.65;
      pulseMs = clamp(Math.round(pulseMs), MIN_PULSE_MS, MAX_PULSE_MS);

      await this.speakWait(
        correcting
          ? `overshot by ${Math.abs(error).toFixed(0)} degrees, turning back ${dir === "L" ? "left" : "right"}`
          : `short ${dir === "L" ? "left" : "right"} pulse, ${Math.round(wantMag)} degrees to go`,
        { important: true }
      );

      const before = await this.compass.getHeading();
      await this._pulse(dir, pulseMs);
      const after = await this.compass.getHeading();
      const cwPulse = compassDelta(before, after);

      // First clear motion: lock compass polarity for this turn.
      if (senseClockwiseForSide == null && Math.abs(cwPulse) > 1.0) {
        if (dir === side) {
          // Commanded `side`; if heading went clockwise, side ≡ clockwise.
          senseClockwiseForSide = cwPulse > 0;
        } else {
          // Commanded opposite; invert the observed sign.
          senseClockwiseForSide = cwPulse < 0;
        }
        this.log(
          `TURN compass sense: ${side} → ${senseClockwiseForSide ? "clockwise" : "counter-clockwise"}`
        );
      }

      progress =
        senseClockwiseForSide == null
          ? lastProgress
          : this.progressToward(side, startHeading, after, senseClockwiseForSide);
      error = target - progress;

      // Learn ms/deg from this pulse's motion toward the commanded dir.
      let senseClockwiseForDir = senseClockwiseForSide;
      if (dir !== side && senseClockwiseForSide != null) {
        senseClockwiseForDir = !senseClockwiseForSide;
      }
      const movedTowardDir =
        senseClockwiseForDir == null ? Math.abs(cwPulse) : senseClockwiseForDir ? cwPulse : -cwPulse;
      const effectiveSleep = Math.max(MIN_PULSE_MS, pulseMs - BLE_STOP_LAG_MS);
      if (movedTowardDir > 0.8) {
        const observed = effectiveSleep / movedTowardDir;
        this.msPerDeg[dir] = clamp(this.msPerDeg[dir] * 0.5 + observed * 0.5, 1.2, 40);
        this.save();
      } else if (Math.abs(cwPulse) < 0.4) {
        this.msPerDeg[dir] = clamp(this.msPerDeg[dir] * 1.12, 1.2, 40);
        this.save();
      }

      // If we meant to correct (shrink) but progress grew, we commanded the wrong motor side.
      if (correcting && progress > lastProgress + 1.5) {
        await this.speakWait(
          "correction went the wrong way, flipping turn sense",
          { important: true }
        );
        if (senseClockwiseForSide != null) {
          senseClockwiseForSide = !senseClockwiseForSide;
          progress = this.progressToward(side, startHeading, after, senseClockwiseForSide);
          error = target - progress;
        }
      }

      lastProgress = progress;

      await this.speakWait(
        `wanted ${target}, now at ${progress.toFixed(0)}, error ${error.toFixed(0)}`,
        { important: true }
      );
      this.log(
        `TURN pulse#${pulse + 1} ${dir}${correcting ? " (back)" : ""} sleep=${pulseMs}ms ` +
          `cwPulse=${cwPulse.toFixed(1)} progress=${progress.toFixed(1)} err=${error.toFixed(1)} ` +
          `ms/° L=${this.msPerDeg.L.toFixed(2)} R=${this.msPerDeg.R.toFixed(2)}`
      );
    }

    await this.stopDrive();
    const endHeading = await this.compass.getHeading();
    const finalProgress =
      senseClockwiseForSide == null
        ? 0
        : this.progressToward(side, startHeading, endHeading, senseClockwiseForSide);

    await this.speakWait("saw", { important: true });
    await this.speakWait(
      `turn complete. wanted ${target} degrees, compass shows ${finalProgress.toFixed(0)} degrees`,
      { important: true }
    );
    this.log(
      `TURN done ${side} wanted=${target}° actual=${finalProgress.toFixed(1)}° ` +
        `${startHeading.toFixed(1)}→${endHeading.toFixed(1)}`
    );

    return {
      side,
      target,
      actual: finalProgress,
      startHeading,
      endHeading,
      dryRun: false,
    };
  }
}
