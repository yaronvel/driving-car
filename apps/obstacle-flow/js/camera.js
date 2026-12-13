/**
 * Camera capture with pixel-level rotation/mirror (not CSS-only).
 * Prefers front (selfie) camera for the physical mount.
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
    this._work = document.createElement("canvas");
    this._workCtx = this._work.getContext("2d", { willReadFrequently: true });
    this._out = document.createElement("canvas");
    this._outCtx = this._out.getContext("2d", { willReadFrequently: true });
    this.frameId = 0;
    this.lastFrameAt = 0;
  }

  get ready() {
    return Boolean(this.stream && this.video.videoWidth);
  }

  async start(facingMode) {
    if (facingMode) this.facingMode = facingMode;
    if (this.stream) {
      // Restart if facing mode changed.
      const track = this.stream.getVideoTracks()[0];
      const settings = track?.getSettings?.() || {};
      if (settings.facingMode === this.facingMode || !facingMode) return;
      this.stop();
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: this.facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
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

  /**
   * Draw current video into outCanvas with rotation+mirror applied to pixels.
   * Returns { width, height, at, frameId } of the normalized landscape frame.
   */
  grabNormalized(outCanvas, maxW, maxH) {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return null;

    const rot = this.rotation;
    const swap = rot === 90 || rot === 270;
    const srcW = swap ? vh : vw;
    const srcH = swap ? vw : vh;

    // Fit into processing budget preserving aspect.
    let dw = srcW;
    let dh = srcH;
    const scale = Math.min(maxW / dw, maxH / dh, 1);
    dw = Math.max(2, Math.round(dw * scale));
    dh = Math.max(2, Math.round(dh * scale));
    // Prefer even sizes for OpenCV.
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
