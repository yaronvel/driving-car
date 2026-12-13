/** Adaptive performance manager for iPhone X. */

export class PerfManager {
  constructor(params) {
    this.params = params;
    this.busy = false;
    this.lastFrameId = -1;
    this.times = [];
    this.maxSamples = 60;
    this.processCount = 0;
    this.skipCount = 0;
    this.windowStart = performance.now();
    this.processedInWindow = 0;
  }

  get procSize() {
    return { w: this.params.procWidth, h: this.params.procHeight };
  }

  get maxFeatures() {
    return this.params.maxFeatures;
  }

  begin(frameId) {
    if (this.busy) {
      this.skipCount += 1;
      return false;
    }
    if (frameId === this.lastFrameId) {
      this.skipCount += 1;
      return false;
    }
    this.busy = true;
    this.lastFrameId = frameId;
    this._t0 = performance.now();
    return true;
  }

  end() {
    const dt = performance.now() - this._t0;
    this.busy = false;
    this.processCount += 1;
    this.processedInWindow += 1;
    this.times.push(dt);
    if (this.times.length > this.maxSamples) this.times.shift();
    this._adapt(dt);
    return dt;
  }

  _adapt(dt) {
    const budget = 1000 / Math.max(4, this.params.targetFps || 10);
    if (dt > budget * 1.6) {
      if (this.params.maxFeatures > 80) this.params.maxFeatures = 80;
      else if (this.params.maxFeatures > 50) this.params.maxFeatures = 50;
      else if (this.params.procWidth > 240) {
        this.params.procWidth = 240;
        this.params.procHeight = 180;
      }
    } else if (dt < budget * 0.55 && this.params.maxFeatures < 120) {
      if (this.params.procWidth < 320) {
        this.params.procWidth = 320;
        this.params.procHeight = 240;
      } else if (this.params.maxFeatures < 80) this.params.maxFeatures = 80;
      else this.params.maxFeatures = 120;
    }
  }

  stats() {
    const sorted = [...this.times].sort((a, b) => a - b);
    const avg = sorted.length
      ? sorted.reduce((s, x) => s + x, 0) / sorted.length
      : 0;
    const p95 = sorted.length
      ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
      : 0;
    const now = performance.now();
    if (now - this.windowStart > 1000) {
      this._fps = this.processedInWindow / ((now - this.windowStart) / 1000);
      this.windowStart = now;
      this.processedInWindow = 0;
    }
    return {
      avgMs: avg,
      p95Ms: p95,
      processFps: this._fps || 0,
      processCount: this.processCount,
      skipCount: this.skipCount,
      maxFeatures: this.params.maxFeatures,
      procWidth: this.params.procWidth,
      procHeight: this.params.procHeight,
    };
  }
}
