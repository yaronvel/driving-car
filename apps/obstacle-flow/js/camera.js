/**
 * Camera capture with pixel-level rotation/mirror (not CSS-only).
 * Optimized for fast open on iPhone / Bluefy.
 */

export class CameraSource {
  constructor() {
    this.video = document.createElement("video");
    this.video.setAttribute("playsinline", "");
    this.video.muted = true;
    this.video.autoplay = true;
    this.stream = null;
    this.rotation = 90;
    this.mirror = false;
    this.facingMode = "environment";
    this._deviceIdCache = { user: null, environment: null };
    this._work = document.createElement("canvas");
    this._workCtx = this._work.getContext("2d", { willReadFrequently: true });
    this.frameId = 0;
    this.lastFrameAt = 0;
  }

  get ready() {
    return Boolean(this.stream && this.video.videoWidth);
  }

  currentFacing() {
    const track = this.stream?.getVideoTracks?.()[0];
    return track?.getSettings?.()?.facingMode || this.facingMode;
  }

  /**
   * Start or switch camera. Fast path: single ideal getUserMedia at modest resolution.
   */
  async start(facingMode, { forceRestart = false } = {}) {
    const next = facingMode || this.facingMode || "environment";
    const same =
      this.stream &&
      this.facingMode === next &&
      !forceRestart &&
      this.currentFacing() === next;
    if (same) return;

    this.facingMode = next;
    this.stop();

    const t0 = performance.now();
    // Modest capture size — we process at ≤320×240 anyway. Big 720p opens are slow on iPhone.
    const base = {
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 30, max: 30 },
    };

    const attempts = [];
    // 1) Cached deviceId (fast after first successful switch)
    if (this._deviceIdCache[next]) {
      attempts.push({ deviceId: { exact: this._deviceIdCache[next] }, ...base });
    }
    // 2) ideal facing — usually works first try on iOS (exact often fails and wastes ~1–2s)
    attempts.push({ facingMode: { ideal: next }, ...base });
    // 3) bare facingMode string
    attempts.push({ facingMode: next, ...base });

    let lastErr = null;
    for (const video of attempts) {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video,
        });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    // 4) Only if needed: enumerate devices (slow / permission-sensitive)
    if (!this.stream) {
      const fromEnum = await this._constraintsFromDevices(next);
      if (fromEnum) {
        try {
          this.stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { ...fromEnum, ...base },
          });
          lastErr = null;
        } catch (err) {
          lastErr = err;
        }
      }
    }

    if (!this.stream) {
      throw lastErr || new Error("Cannot open camera");
    }

    // Remember deviceId for next switch
    try {
      const id = this.stream.getVideoTracks()[0]?.getSettings?.()?.deviceId;
      if (id) this._deviceIdCache[next] = id;
    } catch {
      // ignore
    }

    this.video.srcObject = this.stream;
    await this._waitForVideo();
    console.debug(
      `[camera] open ${next} in ${(performance.now() - t0).toFixed(0)}ms`
    );
  }

  async _waitForVideo() {
    if (this.video.readyState >= 2 && this.video.videoWidth) {
      try {
        await this.video.play();
      } catch {
        // ignore autoplay quirks if already playing
      }
      return;
    }
    await new Promise((resolve, reject) => {
      const ok = () => {
        cleanup();
        resolve();
      };
      const fail = () => {
        cleanup();
        reject(new Error("Camera open timeout"));
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.video.removeEventListener("loadeddata", ok);
        this.video.removeEventListener("error", fail);
      };
      const timer = setTimeout(fail, 4000);
      this.video.addEventListener("loadeddata", ok, { once: true });
      this.video.addEventListener("error", fail, { once: true });
      this.video.play().catch(() => {});
    });
  }

  async _constraintsFromDevices(facing) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === "videoinput");
      if (!cams.length) return null;
      const wantBack = facing === "environment";
      const match = cams.find((d) => {
        const label = (d.label || "").toLowerCase();
        if (wantBack) {
          return (
            label.includes("back") ||
            label.includes("rear") ||
            label.includes("environment") ||
            label.includes("back")
          );
        }
        return (
          label.includes("front") ||
          label.includes("user") ||
          label.includes("face") ||
          label.includes("selfie") ||
          label.includes("front")
        );
      });
      const picked = match || (wantBack ? cams[cams.length - 1] : cams[0]);
      if (!picked?.deviceId) return null;
      this._deviceIdCache[facing] = picked.deviceId;
      return { deviceId: { exact: picked.deviceId } };
    } catch {
      return null;
    }
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  setTransform(rotation, mirror) {
    this.rotation = ((rotation % 360) + 360) % 360;
    this.mirror = Boolean(mirror);
  }

  grabNormalized(outCanvas, maxW, maxH) {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return null;

    const rot = this.rotation;
    const swap = rot === 90 || rot === 270;
    const srcW = swap ? vh : vw;
    const srcH = swap ? vw : vh;

    let dw = srcW;
    let dh = srcH;
    const scale = Math.min(maxW / dw, maxH / dh, 1);
    dw = Math.max(2, Math.round(dw * scale));
    dh = Math.max(2, Math.round(dh * scale));
    dw -= dw % 2;
    dh -= dh % 2;

    this._work.width = vw;
    this._work.height = vh;
    this._workCtx.drawImage(this.video, 0, 0);

    outCanvas.width = dw;
    outCanvas.height = dh;
    const ctx = outCanvas.getContext("2d", { willReadFrequently: true });
    ctx.save();
    ctx.clearRect(0, 0, dw, dh);
    ctx.translate(dw / 2, dh / 2);
    if (this.mirror) ctx.scale(-1, 1);
    ctx.rotate((rot * Math.PI) / 180);
    if (swap) {
      ctx.drawImage(this._work, -dh / 2, -dw / 2, dh, dw);
    } else {
      ctx.drawImage(this._work, -dw / 2, -dh / 2, dw, dh);
    }
    ctx.restore();

    this.frameId += 1;
    this.lastFrameAt = performance.now();
    return {
      width: dw,
      height: dh,
      at: this.lastFrameAt,
      frameId: this.frameId,
      canvas: outCanvas,
    };
  }
}
