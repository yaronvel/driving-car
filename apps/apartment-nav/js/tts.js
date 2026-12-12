export class DebugTts {
  constructor() {
    this.enabled = true;
    this.lastText = "";
    this.lastAt = 0;
    this.minGapMs = 400;
    this.queue = [];
    this.draining = false;
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (!this.enabled && "speechSynthesis" in window) {
      this.queue = [];
      speechSynthesis.cancel();
      this.draining = false;
    }
  }

  speak(text, opts = {}) {
    if (!this.enabled || !text || !("speechSynthesis" in window)) return;
    const normalized = String(text).replace(/\s+/g, " ").trim();
    if (!normalized) return;

    if (opts.force) {
      this.queue = [];
      if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
      this.draining = false;
      this.queue.push(normalized);
      this.lastText = normalized;
      this.lastAt = performance.now();
      this._drain();
      return;
    }

    const now = performance.now();
    if (normalized === this.lastText && now - this.lastAt < (opts.gapMs ?? this.minGapMs) * 2) {
      return;
    }
    this.lastText = normalized;
    this.lastAt = now;
    this.queue.push(normalized);
    // Cap backlog so we stay near real time during turns.
    if (this.queue.length > 8) this.queue.splice(0, this.queue.length - 8);
    this._drain();
  }

  _drain() {
    if (this.draining || !this.enabled) return;
    if (!this.queue.length) return;
    if (speechSynthesis.speaking || speechSynthesis.pending) {
      setTimeout(() => this._drain(), 120);
      return;
    }

    this.draining = true;
    const next = this.queue.shift();
    const u = new SpeechSynthesisUtterance(next);
    u.rate = 1.05;
    const done = () => {
      this.draining = false;
      if (this.queue.length) this._drain();
    };
    u.onend = done;
    u.onerror = done;
    speechSynthesis.speak(u);
  }
}
