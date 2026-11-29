/** Rate-limited speech for run-time debug (readable from across the room). */

export class DebugTts {
  constructor() {
    this.enabled = true;
    this.lastText = "";
    this.lastAt = 0;
    this.minGapMs = 2200;
    this._speaking = false;
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.cancel();
  }

  cancel() {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    this._speaking = false;
  }

  /**
   * Speak status aloud. Skips near-duplicates and avoids stacking utterances
   * (which freezes some Android Chrome builds).
   * @param {string} text
   * @param {{force?: boolean, gapMs?: number}} [opts]
   */
  speak(text, opts = {}) {
    if (!this.enabled || !text || !("speechSynthesis" in window)) return;

    const normalized = String(text).replace(/\s+/g, " ").trim();
    if (!normalized) return;

    const now = performance.now();
    const gap = opts.gapMs ?? this.minGapMs;

    if (!opts.force) {
      if (normalized === this.lastText && now - this.lastAt < gap * 1.5) return;
      if (now - this.lastAt < gap) return;
      if (this._speaking || speechSynthesis.speaking) return;
    }

    this.lastText = normalized;
    this.lastAt = now;

    // Avoid cancel-storms unless we must interrupt.
    if (opts.force && (speechSynthesis.speaking || speechSynthesis.pending)) {
      speechSynthesis.cancel();
    }

    const u = new SpeechSynthesisUtterance(normalized);
    u.rate = 1.05;
    u.pitch = 1;
    u.volume = 1;
    this._speaking = true;
    u.onend = () => {
      this._speaking = false;
    };
    u.onerror = () => {
      this._speaking = false;
    };
    speechSynthesis.speak(u);
  }
}
