export class DebugTts {
  constructor() {
    this.enabled = true;
    this.lastText = "";
    this.lastAt = 0;
    this.minGapMs = 1800;
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (!this.enabled && "speechSynthesis" in window) speechSynthesis.cancel();
  }

  speak(text, opts = {}) {
    if (!this.enabled || !text || !("speechSynthesis" in window)) return;
    const normalized = String(text).replace(/\s+/g, " ").trim();
    if (!normalized) return;

    const now = performance.now();
    const gapMs = opts.gapMs ?? this.minGapMs;
    if (!opts.force && normalized === this.lastText && now - this.lastAt < gapMs * 1.5) return;
    if (!opts.force && now - this.lastAt < gapMs) return;

    this.lastText = normalized;
    this.lastAt = now;
    if (opts.force && (speechSynthesis.speaking || speechSynthesis.pending)) {
      speechSynthesis.cancel();
    }
    const u = new SpeechSynthesisUtterance(normalized);
    u.rate = 1.02;
    speechSynthesis.speak(u);
  }
}
