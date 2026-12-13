/**
 * Phone compass heading for Bluefy / Safari on iPhone.
 * Prefers webkitCompassHeading (magnetic north, 0–360 clockwise).
 */

export class Compass {
  constructor() {
    this.heading = null;
    this.accuracy = null;
    this.enabled = false;
    this.lastError = "";
    this._onReading = null;
    this._handler = (event) => this._handle(event);
  }

  get ready() {
    return this.enabled && Number.isFinite(this.heading);
  }

  onReading(cb) {
    this._onReading = cb;
  }

  /** Absolute shortest signed delta degrees (positive = clockwise / right). */
  static delta(fromDeg, toDeg) {
    let d = toDeg - fromDeg;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return d;
  }

  async requestPermission() {
    this.lastError = "";
    if (typeof DeviceOrientationEvent === "undefined") {
      this.lastError = "DeviceOrientationEvent unavailable";
      throw new Error(this.lastError);
    }

    if (typeof DeviceOrientationEvent.requestPermission === "function") {
      // absolute=true asks for magnetometer on newer iOS; Bluefy/WebKit still
      // delivers webkitCompassHeading on the regular deviceorientation event.
      let state;
      try {
        state = await DeviceOrientationEvent.requestPermission(true);
      } catch {
        state = await DeviceOrientationEvent.requestPermission();
      }
      if (state !== "granted") {
        this.lastError = `compass permission ${state}`;
        throw new Error(this.lastError);
      }
    }

    this.stop();
    window.addEventListener("deviceorientation", this._handler, true);
    this.enabled = true;

    // Wait briefly for a first sample.
    const ok = await this.waitForReading(2500);
    if (!ok) {
      this.lastError = "no compass samples yet — keep phone level";
      throw new Error(this.lastError);
    }
  }

  stop() {
    window.removeEventListener("deviceorientation", this._handler, true);
    this.enabled = false;
  }

  _handle(event) {
    let heading = null;
    if (typeof event.webkitCompassHeading === "number" && event.webkitCompassHeading >= 0) {
      heading = event.webkitCompassHeading;
      this.accuracy =
        typeof event.webkitCompassAccuracy === "number" ? event.webkitCompassAccuracy : null;
    } else if (event.absolute === true && typeof event.alpha === "number") {
      // Fallback: absolute alpha is degrees from north, opposite sign convention.
      heading = (360 - event.alpha) % 360;
      this.accuracy = null;
    } else if (typeof event.alpha === "number") {
      // Last resort: relative alpha — usable for deltas during a short turn.
      heading = (360 - event.alpha) % 360;
      this.accuracy = null;
    }

    if (heading == null || Number.isNaN(heading)) return;
    this.heading = ((heading % 360) + 360) % 360;
    this._onReading?.(this.heading, this.accuracy);
  }

  async waitForReading(timeoutMs = 2000) {
    if (Number.isFinite(this.heading)) return true;
    const start = performance.now();
    while (performance.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 40));
      if (Number.isFinite(this.heading)) return true;
    }
    return Number.isFinite(this.heading);
  }

  /** Fresh-ish reading; waits up to timeoutMs if none yet. */
  async getHeading(timeoutMs = 800) {
    if (!this.enabled) throw new Error("compass not enabled");
    await this.waitForReading(timeoutMs);
    if (!Number.isFinite(this.heading)) throw new Error("compass heading unavailable");
    return this.heading;
  }
}
