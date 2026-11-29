/** Rate-limited speech for run-time debug (readable from across the room). */

/** @typedef {'low' | 'normal' | 'high'} SpeakPriority */

const PRIORITY = { low: 0, normal: 1, high: 2 };

/** Never speak motor stop / payload S chatter. */
function isStopSpeech(text) {
  const t = text.toLowerCase();
  if (/\bpayload\s*s\b/.test(t)) return true;
  if (/\bcommand\s+stop\b/.test(t)) return true;
  if (t === "stop" || t === "stopped" || t === "stopping") return true;
  if (/\bstopping\b/.test(t)) return true;
  if (/\btoo close, stopping\b/.test(t)) return true;
  return false;
}

export class DebugTts {
  constructor() {
    this.enabled = true;
    this.lastText = "";
    this.lastAt = 0;
    this.minGapMs = 2200;
    this._speaking = false;
    this._priority = PRIORITY.normal;
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.cancel();
  }

  cancel() {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    this._speaking = false;
    this._priority = PRIORITY.normal;
  }

  /**
   * Speak status aloud.
   * Higher priority (e.g. motor commands) interrupts lower (e.g. orientation).
   * Stop / payload S is always suppressed.
   * @param {string} text
   * @param {{force?: boolean, gapMs?: number, priority?: SpeakPriority}} [opts]
   */
  speak(text, opts = {}) {
    if (!this.enabled || !text || !("speechSynthesis" in window)) return;

    const normalized = String(text).replace(/\s+/g, " ").trim();
    if (!normalized) return;
    if (isStopSpeech(normalized)) return;

    const now = performance.now();
    const gap = opts.gapMs ?? this.minGapMs;
    const priority = PRIORITY[opts.priority ?? "normal"] ?? PRIORITY.normal;
    const busy = this._speaking || speechSynthesis.speaking || speechSynthesis.pending;

    if (!opts.force) {
      if (normalized === this.lastText && now - this.lastAt < gap * 1.5) return;
      if (now - this.lastAt < gap && priority <= this._priority) return;
    }

    if (busy) {
      if (priority > this._priority || opts.force) {
        speechSynthesis.cancel();
        this._speaking = false;
      } else {
        return;
      }
    }

    this.lastText = normalized;
    this.lastAt = now;
    this._priority = priority;

    const u = new SpeechSynthesisUtterance(normalized);
    u.rate = 1.05;
    u.pitch = 1;
    u.volume = 1;
    this._speaking = true;
    u.onend = () => {
      this._speaking = false;
      this._priority = PRIORITY.normal;
    };
    u.onerror = () => {
      this._speaking = false;
      this._priority = PRIORITY.normal;
    };
    speechSynthesis.speak(u);
  }
}
