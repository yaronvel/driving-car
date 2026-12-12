/**
 * Queued TTS tuned for iPhone / Bluefy.
 * Avoid pause/resume watchdogs on iOS — they often permanently silence speech.
 */

function isAppleMobile() {
  const ua = navigator.userAgent || "";
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export class DebugTts {
  constructor() {
    this.enabled = true;
    this.lastText = "";
    this.lastAt = 0;
    this.minGapMs = 400;
    this.queue = [];
    this.draining = false;
    this.generation = 0;
    this.apple = isAppleMobile();
    this.unlocked = false;
    this._stuckTimer = 0;
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (!this.enabled && "speechSynthesis" in window) {
      this._clearQueue();
      try {
        speechSynthesis.cancel();
      } catch {
        // ignore
      }
      this.draining = false;
    }
  }

  /** Call from a user-gesture handler so iOS allows later speech. */
  unlock() {
    if (!("speechSynthesis" in window)) return;
    try {
      speechSynthesis.getVoices();
      const warm = new SpeechSynthesisUtterance(" ");
      warm.volume = 0.01;
      warm.rate = 1.2;
      speechSynthesis.speak(warm);
      this.unlocked = true;
    } catch {
      // ignore
    }
  }

  speak(text, opts = {}) {
    void this.speakWait(text, opts);
  }

  speakWait(text, opts = {}) {
    if (!this.enabled || !text || !("speechSynthesis" in window)) {
      return Promise.resolve();
    }
    const normalized = String(text).replace(/\s+/g, " ").trim();
    if (!normalized) return Promise.resolve();

    if (opts.force) {
      this._clearQueue();
      this.generation += 1;
      try {
        speechSynthesis.cancel();
      } catch {
        // ignore
      }
      this.draining = false;
    } else {
      const now = performance.now();
      const gap = opts.gapMs ?? this.minGapMs;
      if (
        !opts.important &&
        normalized === this.lastText &&
        now - this.lastAt < gap * 2
      ) {
        return Promise.resolve();
      }
      // Even important repeats: skip identical lines that just spoke.
      if (
        opts.important &&
        normalized === this.lastText &&
        now - this.lastAt < Math.max(gap, 1800)
      ) {
        return Promise.resolve();
      }
    }

    this.lastText = normalized;
    this.lastAt = performance.now();

    // Keep lines short for iOS reliability.
    const chunks = this._chunk(normalized);

    return new Promise((resolve) => {
      const items = chunks.map((chunk, i) => ({
        text: chunk,
        resolve: i === chunks.length - 1 ? resolve : null,
        important: Boolean(opts.important || opts.force),
      }));
      this.queue.push(...items);
      while (this.queue.length > 16) {
        const dropAt = this.queue.findIndex((q) => !q.important);
        if (dropAt < 0) {
          // Drop oldest non-final if all important.
          const dropped = this.queue.shift();
          dropped?.resolve?.();
          break;
        }
        const dropped = this.queue.splice(dropAt, 1)[0];
        dropped.resolve?.();
      }
      this._drain();
    });
  }

  _chunk(text) {
    if (text.length <= 90) return [text];
    const parts = [];
    let rest = text;
    while (rest.length > 90) {
      let cut = rest.lastIndexOf(" ", 90);
      if (cut < 40) cut = 90;
      parts.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) parts.push(rest);
    return parts.filter(Boolean);
  }

  _clearQueue() {
    for (const item of this.queue) item.resolve?.();
    this.queue = [];
  }

  _drain() {
    if (this.draining || !this.enabled) return;
    if (!this.queue.length) return;

    // If the engine claims busy but is stuck, recover once.
    if (speechSynthesis.speaking || speechSynthesis.pending) {
      if (!this._stuckTimer) {
        this._stuckTimer = setTimeout(() => {
          this._stuckTimer = 0;
          // Only cancel if we appear wedged with a non-empty queue.
          if (
            this.enabled &&
            this.queue.length &&
            (speechSynthesis.speaking || speechSynthesis.pending)
          ) {
            try {
              speechSynthesis.cancel();
            } catch {
              // ignore
            }
            this.draining = false;
            this._drain();
          }
        }, 16000);
      }
      setTimeout(() => this._drain(), 200);
      return;
    }

    if (this._stuckTimer) {
      clearTimeout(this._stuckTimer);
      this._stuckTimer = 0;
    }

    this.draining = true;
    const next = this.queue.shift();
    const gen = this.generation;
    const u = new SpeechSynthesisUtterance(next.text);
    u.rate = this.apple ? 1.0 : 1.05;
    u.pitch = 1;
    u.volume = 1;

    let settled = false;
    const finish = () => {
      if (settled || gen !== this.generation) return;
      settled = true;
      this.draining = false;
      next.resolve?.();
      // Small gap helps iOS start the next utterance.
      setTimeout(() => this._drain(), this.apple ? 120 : 40);
    };

    u.onend = finish;
    u.onerror = finish;

    try {
      // Do NOT pause/resume on iOS — that often kills speech permanently.
      speechSynthesis.speak(u);
    } catch {
      finish();
      return;
    }

    // If speak() silently no-ops (common after iOS backgrounding), retry once.
    setTimeout(() => {
      if (settled || gen !== this.generation) return;
      if (!speechSynthesis.speaking && !speechSynthesis.pending) {
        try {
          speechSynthesis.speak(u);
        } catch {
          finish();
        }
      }
    }, 400);

    // Last-resort unblock — only after a generous window, and only if not speaking.
    setTimeout(() => {
      if (settled || gen !== this.generation) return;
      if (!speechSynthesis.speaking) finish();
    }, Math.max(10000, 1500 + next.text.length * 120));
  }
}
