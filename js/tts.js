/** Rate-limited speech for run-time debug. */

export class DebugTts {
  constructor() {
    this.enabled = true;
    this.lastText = "";
    this.lastAt = 0;
    this.minGapMs = 1600;
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.cancel();
  }

  cancel() {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  }

  /**
   * Speak only when the message changes (or after a gap).
   * @param {string} text
   * @param {{force?: boolean}} [opts]
   */
  speak(text, opts = {}) {
    if (!this.enabled || !text || !("speechSynthesis" in window)) return;
    const now = performance.now();
    if (!opts.force && text === this.lastText && now - this.lastAt < this.minGapMs * 2) {
      return;
    }
    if (!opts.force && now - this.lastAt < this.minGapMs) return;

    this.lastText = text;
    this.lastAt = now;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    u.pitch = 1;
    u.volume = 1;
    speechSynthesis.speak(u);
  }
}
