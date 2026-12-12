/**
 * Closed-loop L/R turns using phone compass.
 * Targets small headings (3–7°), corrects overshoot, learns ms/degree on the fly.
 */

const STORAGE_KEY = "apartment-nav-turn-learn-v1";
const MIN_TARGET = 3;
const MAX_TARGET = 7;
const DEFAULT_TARGET = 5;

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class TurnController {
  constructor({
    compass,
    sendDrive,
    stopDrive,
    speak,
    log,
    isDryRun,
    isAlive,
    invertSteer,
  }) {
    this.compass = compass;
    this.sendDrive = sendDrive;
    this.stopDrive = stopDrive;
    this.speak = speak;
    this.log = log;
    this.isDryRun = isDryRun;
    this.isAlive = isAlive;
    this.invertSteer = invertSteer || (() => false);

    // ms of spin command per measured compass degree (learned separately).
    this.msPerDeg = { L: 28, R: 28 };
    this.load();
  }

  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data?.msPerDeg?.L > 5 && data?.msPerDeg?.R > 5) {
        this.msPerDeg.L = clamp(data.msPerDeg.L, 8, 120);
        this.msPerDeg.R = clamp(data.msPerDeg.R, 8, 120);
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

  /**
   * @param {"L"|"R"} side logical turn (before invert-steer mapping inside sendDrive)
   * @param {number} targetDeg desired absolute turn magnitude (clamped 3–7)
   */
  async execute(side, targetDeg) {
    const target = TurnController.clampTarget(targetDeg);
    if (side !== "L" && side !== "R") {
      throw new Error(`invalid turn side ${side}`);
    }

    if (!this.compass.ready) {
      this.speak(`cannot turn, compass not ready`);
      throw new Error("compass not ready");
    }

    const startHeading = await this.compass.getHeading();
    this.speak(
      `calculating ${side === "L" ? "left" : "right"} turn of ${target} degrees. ` +
        `compass starts at ${Math.round(startHeading)} degrees. ` +
        `learned rate ${Math.round(this.msPerDeg[side])} milliseconds per degree`
    );
    this.log(
      `TURN start ${side} target=${target}° heading=${startHeading.toFixed(1)} ms/°=${this.msPerDeg[side].toFixed(1)}`
    );

    if (this.isDryRun()) {
      this.speak(`dry run, skipping motors. wanted ${target} degrees`);
      await sleep(400);
      return {
        side,
        target,
        actual: 0,
        startHeading,
        endHeading: startHeading,
        dryRun: true,
      };
    }

    // Signed remaining: positive means still need more of `side`.
    let remaining = target;
    let totalActual = 0;
    const maxPulses = 6;

    for (let pulse = 0; pulse < maxPulses; pulse += 1) {
      if (!this.isAlive()) break;
      if (Math.abs(remaining) < 0.9) break;

      const dir = remaining > 0 ? side : side === "L" ? "R" : "L";
      const wantMag = Math.abs(remaining);
      const correcting = remaining < 0;

      // Conservative first pulse / corrections stay short so we do not overshoot hard.
      let pulseMs = wantMag * this.msPerDeg[dir];
      if (pulse === 0) pulseMs *= 0.75;
      if (correcting) pulseMs *= 0.7;
      pulseMs = clamp(Math.round(pulseMs), 70, 420);

      this.speak(
        correcting
          ? `overshot, turning back ${dir === "L" ? "left" : "right"} for ${pulseMs} milliseconds`
          : `turning ${dir === "L" ? "left" : "right"} for ${pulseMs} milliseconds, aiming for ${wantMag.toFixed(1)} degrees`
      );

      const before = await this.compass.getHeading();
      await this.sendDrive(dir, 0);
      await sleep(pulseMs);
      await this.stopDrive();
      // Let motors and magnetometer settle.
      await sleep(220);
      const after = await this.compass.getHeading();

      const clockWise = CompassDelta(before, after);
      // Logical R → clockwise heading increase, unless invert-steer swaps motors.
      const invert = Boolean(this.invertSteer());
      const dirClockwise = (dir === "R") !== invert;
      const sideClockwise = (side === "R") !== invert;
      const signedTowardDir = dirClockwise ? clockWise : -clockWise;
      const moved = Math.max(0, signedTowardDir);

      if (moved > 0.4 && pulseMs > 50) {
        const observed = pulseMs / moved;
        // EMA so one bad reading does not wreck the model.
        this.msPerDeg[dir] = clamp(this.msPerDeg[dir] * 0.55 + observed * 0.45, 8, 120);
        this.save();
      }

      // Progress toward original `side` (positive good).
      const progress = sideClockwise ? clockWise : -clockWise;
      totalActual += progress;
      remaining = target - totalActual;

      this.speak(
        `wanted ${target} degrees ${side === "L" ? "left" : "right"}, ` +
          `compass moved ${progress.toFixed(1)} degrees this pulse, ` +
          `total ${totalActual.toFixed(1)} degrees, ` +
          `remaining ${remaining.toFixed(1)}. ` +
          `learning ${Math.round(this.msPerDeg[dir])} milliseconds per degree for ${dir === "L" ? "left" : "right"}`
      );
      this.log(
        `TURN pulse#${pulse + 1} ${dir} ${pulseMs}ms cwΔ=${clockWise.toFixed(1)} ` +
          `total=${totalActual.toFixed(1)} rem=${remaining.toFixed(1)} ms/° L=${this.msPerDeg.L.toFixed(1)} R=${this.msPerDeg.R.toFixed(1)}`
      );

      // If we somehow spun the wrong way a lot, invert learning lightly next time.
      if (signedTowardDir < -1.5) {
        this.speak(`compass moved the wrong way, check invert left right`);
      }
    }

    await this.stopDrive();
    const endHeading = await this.compass.getHeading();
    const invert = Boolean(this.invertSteer());
    const sideClockwise = (side === "R") !== invert;
    const finalClockWise = CompassDelta(startHeading, endHeading);
    const finalDelta = sideClockwise ? finalClockWise : -finalClockWise;

    this.speak(
      `turn done. wanted ${target} degrees, compass shows ${finalDelta.toFixed(1)} degrees`
    );
    this.log(
      `TURN done ${side} wanted=${target}° actual=${finalDelta.toFixed(1)}° ` +
        `${startHeading.toFixed(1)}→${endHeading.toFixed(1)}`
    );

    return {
      side,
      target,
      actual: finalDelta,
      startHeading,
      endHeading,
      dryRun: false,
    };
  }
}

function CompassDelta(fromDeg, toDeg) {
  let d = toDeg - fromDeg;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}
