export class DebugTts {
  constructor() {
    this.enabled = true;
    this.lastText = "";
    this.lastAt = 0;
    this.minGapMs = 300;
    this.queue = [];
    this.draining = false;
    this._resumeTimer = 0;
    this._startResumeWatchdog();
  }

  _startResumeWatchdog() {
    // iOS / Bluefy often pauses speechSynthesis mid-utterance until resume().
    if (!("speechSynthesis" in window)) return;
    clearInterval(this._resumeTimer);
    this._resumeTimer = setInterval(() => {
      if (!this.enabled) return;
      try {
        if (speechSynthesis.speaking || speechSynthesis.pending) {
          speechSynthesis.resume();
        }
      } catch {
        // ignore
      }
      if (!this.draining && this.queue.length) this._drain();
    }, 4000);
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (!this.enabled && "speechSynthesis" in window) {
      this.queue.forEach((item) => item.resolve?.());
      this.queue = [];
      speechSynthesis.cancel();
      this.draining = false;
    }
  }

  /** Fire-and-forget (still queued). */
  speak(text, opts = {}) {
    void this.speakWait(text, opts);
  }

  /**
   * Queue speech and resolve when that utterance finishes (or is skipped/disabled).
   * Use during turns so narration cannot fall behind motors and get dropped.
   */
  speakWait(text, opts = {}) {
    if (!this.enabled || !text || !("speechSynthesis" in window)) {
      return Promise.resolve();
    }
    const normalized = String(text).replace(/\s+/g, " ").trim();
    if (!normalized) return Promise.resolve();

    if (opts.force) {
      this.queue.forEach((item) => item.resolve?.());
      this.queue = [];
      if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
      this.draining = false;
    } else {
      const now = performance.now();
      if (
        !opts.important &&
        normalized === this.lastText &&
        now - this.lastAt < (opts.gapMs ?? this.minGapMs) * 2
      ) {
        return Promise.resolve();
      }
    }

    this.lastText = normalized;
    this.lastAt = performance.now();

    return new Promise((resolve) => {
      this.queue.push({
        text: normalized,
        resolve,
        important: Boolean(opts.important || opts.force),
      });
      // Prefer keeping important lines if backlog grows.
      while (this.queue.length > 12) {
        const dropAt = this.queue.findIndex((q) => !q.important);
        if (dropAt < 0) break;
        const dropped = this.queue.splice(dropAt, 1)[0];
        dropped.resolve?.();
      }
      this._drain();
    });
  }

  _drain() {
    if (this.draining || !this.enabled) return;
    if (!this.queue.length) return;
    if (speechSynthesis.speaking || speechSynthesis.pending) {
      try {
        speechSynthesis.resume();
      } catch {
        // ignore
      }
      setTimeout(() => this._drain(), 150);
      return;
    }

    this.draining = true;
    const next = this.queue.shift();
    const u = new SpeechSynthesisUtterance(next.text);
    u.rate = 1.08;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      this.draining = false;
      next.resolve?.();
      if (this.queue.length) this._drain();
    };
    u.onend = done;
    u.onerror = done;
    try {
      speechSynthesis.speak(u);
      speechSynthesis.resume();
    } catch {
      done();
      return;
    }
    // Safety: if iOS swallows onend, unblock the queue.
    setTimeout(done, Math.min(12000, 800 + next.text.length * 80));
  }
}
