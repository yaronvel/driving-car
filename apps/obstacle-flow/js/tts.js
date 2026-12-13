/**
 * Short-phrase TTS. Never blocks the drive loop — backlog is dropped aggressively.
 */

export class ShortTts {
  constructor() {
    this.enabled = true;
    this.lastText = "";
    this.lastAt = 0;
    this.busy = false;
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (!this.enabled && "speechSynthesis" in window) {
      try {
        speechSynthesis.cancel();
      } catch {
        // ignore
      }
      this.busy = false;
    }
  }

  unlock() {
    if (!("speechSynthesis" in window)) return;
    try {
      speechSynthesis.getVoices();
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0.01;
      speechSynthesis.speak(u);
    } catch {
      // ignore
    }
  }

  /** Fire-and-forget. Skips if engine busy or same line recently. */
  say(text, gapMs = 1200) {
    if (!this.enabled || !text || !("speechSynthesis" in window)) return;
    const t = String(text).replace(/\s+/g, " ").trim();
    if (!t) return;
    const now = performance.now();
    if (t === this.lastText && now - this.lastAt < gapMs) return;
    if (this.busy || speechSynthesis.speaking || speechSynthesis.pending) return;

    this.lastText = t;
    this.lastAt = now;
    this.busy = true;
    const u = new SpeechSynthesisUtterance(t);
    u.rate = 1.15;
    const done = () => {
      this.busy = false;
    };
    u.onend = done;
    u.onerror = done;
    try {
      speechSynthesis.speak(u);
    } catch {
      done();
    }
    setTimeout(done, 2500);
  }
}
