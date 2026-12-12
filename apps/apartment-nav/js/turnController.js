/**
 * Closed-loop L/R turns using phone compass.
 * Targets 12–25°, corrects overshoot, learns ms/degree on the fly.
 *
 * Full L/R spin is fast on this chassis. BLE write latency also adds motion
 * after we "intend" to stop, so pulses must stay short and learning must
 * allow very low ms/degree values.
 */

const STORAGE_KEY = "apartment-nav-turn-learn-v2";
const MIN_TARGET = 12;
const MAX_TARGET = 25;
const DEFAULT_TARGET = 18;

/** Phone sleep time for motors; actual motion ≈ sleep + BLE RTT. */
const MIN_PULSE_MS = 25;
const MAX_PULSE_MS = 220;
/** Subtract from sleep because stop also takes time to arrive over BLE. */
const BLE_STOP_LAG_MS = 45;
/** Never try to finish the whole turn in one pulse. */
const MAX_DEG_PER_PULSE = 10;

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
    this.speakWait = speakWait || ((text, opts) => {
      this.speak(text, opts);
      return Promise.resolve();
    });
    this.log = log;
    this.isDryRun = isDryRun;
    this.isAlive = isAlive;
    this.invertSteer = invertSteer || (() => false);

    // ms of *phone sleep* per compass degree (learned). Start low — spin is fast.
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
    // Second stop helps if the first write was delayed/dropped.
    await sleep(30);
    await this.stopDrive();
    // Magnetometer settle.
    await sleep(280);
  }

  /**
   * @param {"L"|"R"} side logical turn (before invert-steer mapping inside sendDrive)
   * @param {number} targetDeg desired absolute turn magnitude (clamped 12–25)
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

    // Signed remaining: positive means still need more of `side`.
    let remaining = target;
    let totalActual = 0;
    const maxPulses = 10;
    const doneEps = 2.0;

    for (let pulse = 0; pulse < maxPulses; pulse += 1) {
      if (!this.isAlive()) break;
      if (Math.abs(remaining) < doneEps) break;

      const dir = remaining > 0 ? side : side === "L" ? "R" : "L";
      const wantMag = Math.abs(remaining);
      const correcting = remaining < 0;

      // Cap degrees this pulse aims for — short bursts beat one long spin.
      let aimDeg = Math.min(wantMag, MAX_DEG_PER_PULSE);
      if (pulse === 0) aimDeg = Math.min(aimDeg, 6); // tiny probe first
      if (correcting) aimDeg = Math.min(aimDeg, 5);

      let pulseMs = aimDeg * this.msPerDeg[dir];
      if (correcting) pulseMs *= 0.7;
      pulseMs = clamp(Math.round(pulseMs), MIN_PULSE_MS, MAX_PULSE_MS);

      await this.speakWait(
        correcting
          ? `overshot, short turn back ${dir === "L" ? "left" : "right"}`
          : `short ${dir === "L" ? "left" : "right"} pulse, ${Math.round(wantMag)} degrees to go`,
        { important: true }
      );

      const before = await this.compass.getHeading();
      await this._pulse(dir, pulseMs);
      const after = await this.compass.getHeading();

      const clockWise = CompassDelta(before, after);
      const invert = Boolean(this.invertSteer());
      const dirClockwise = (dir === "R") !== invert;
      const sideClockwise = (side === "R") !== invert;
      const signedTowardDir = dirClockwise ? clockWise : -clockWise;
      const moved = Math.max(0, signedTowardDir);

      // Learn from effective sleep (after lag compensation), not wall motion time.
      const effectiveSleep = Math.max(MIN_PULSE_MS, pulseMs - BLE_STOP_LAG_MS);
      if (moved > 0.8) {
        const observed = effectiveSleep / moved;
        this.msPerDeg[dir] = clamp(this.msPerDeg[dir] * 0.5 + observed * 0.5, 1.2, 40);
        this.save();
      } else if (moved < 0.3) {
        // Almost no motion — nudge rate up slightly so next pulse is longer.
        this.msPerDeg[dir] = clamp(this.msPerDeg[dir] * 1.15, 1.2, 40);
        this.save();
      }

      const progress = sideClockwise ? clockWise : -clockWise;
      totalActual += progress;
      remaining = target - totalActual;

      await this.speakWait(
        `wanted ${target}, moved ${progress.toFixed(0)}, total ${totalActual.toFixed(0)}, remaining ${remaining.toFixed(0)}`,
        { important: true }
      );
      this.log(
        `TURN pulse#${pulse + 1} ${dir} sleep=${pulseMs}ms cwΔ=${clockWise.toFixed(1)} ` +
          `total=${totalActual.toFixed(1)} rem=${remaining.toFixed(1)} ms/° L=${this.msPerDeg.L.toFixed(2)} R=${this.msPerDeg.R.toFixed(2)}`
      );

      if (signedTowardDir < -1.5) {
        await this.speakWait("compass moved the wrong way, check invert left right", {
          important: true,
        });
      }

      // If a single pulse already blew past target by a lot, correct next loop.
      if (remaining < -doneEps) {
        await this.speakWait(
          `overshot to ${totalActual.toFixed(0)} degrees, correcting`,
          { important: true }
        );
      }
    }

    await this.stopDrive();
    const endHeading = await this.compass.getHeading();
    const invert = Boolean(this.invertSteer());
    const sideClockwise = (side === "R") !== invert;
    const finalClockWise = CompassDelta(startHeading, endHeading);
    const finalDelta = sideClockwise ? finalClockWise : -finalClockWise;

    await this.speakWait("saw", { important: true });
    await this.speakWait(
      `turn complete. wanted ${target} degrees, compass shows ${finalDelta.toFixed(0)} degrees`,
      { important: true }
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
