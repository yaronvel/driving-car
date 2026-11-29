export class CameraPreview {
  constructor(videoEl, canvasEl) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.sampleCanvas = document.createElement("canvas");
    this.sampleCtx = this.sampleCanvas.getContext("2d", {
      willReadFrequently: true,
    });
    this.stream = null;
    this.running = false;
    this.timer = 0;
    this.onTick = null;
    this.intervalMs = 500;
    this.sampleWidth = 160;
    this.sampleHeight = 120;
  }

  get ready() {
    return Boolean(this.stream);
  }

  async start() {
    if (this.stream) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.fitCanvas();
    this.sampleCanvas.width = this.sampleWidth;
    this.sampleCanvas.height = this.sampleHeight;
  }

  stop() {
    this.stopLoop();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  setIntervalMs(ms) {
    this.intervalMs = Math.max(100, Number(ms) || 500);
    if (this.running) {
      this.stopLoop();
      this.startLoop();
    }
  }

  startLoop() {
    if (!this.ready || this.running) return;
    this.running = true;
    this.schedule();
  }

  stopLoop() {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = 0;
  }

  schedule() {
    if (!this.running) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), this.intervalMs);
  }

  tick() {
    if (!this.running) return;
    this.fitCanvas();
    const sample = this.captureSample();
    this.onTick?.({
      at: performance.now(),
      width: this.canvas.width,
      height: this.canvas.height,
      sample,
    });
    this.schedule();
  }

  fitCanvas() {
    const w = this.video.videoWidth || 640;
    const h = this.video.videoHeight || 480;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  captureSample() {
    const w = this.sampleCanvas.width;
    const h = this.sampleCanvas.height;
    this.sampleCtx.drawImage(this.video, 0, 0, w, h);
    const imageData = this.sampleCtx.getImageData(0, 0, w, h);
    return { imageData, width: w, height: h };
  }

  drawPhase1Overlay(metrics, decision) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!w || !h) return;
    ctx.clearRect(0, 0, w, h);

    // Free-space mask (green) vs obstacle (red tint).
    if (metrics?.mask && metrics.width && metrics.height) {
      const mw = metrics.width;
      const mh = metrics.height;
      const overlay = ctx.createImageData(mw, mh);
      for (let i = 0; i < metrics.mask.length; i += 1) {
        const o = i * 4;
        if (metrics.mask[i]) {
          overlay.data[o] = 40;
          overlay.data[o + 1] = 200;
          overlay.data[o + 2] = 120;
          overlay.data[o + 3] = 70;
        } else {
          // Only tint lower 80% so HUD stays readable.
          const y = Math.floor(i / mw);
          if (y > mh * 0.2) {
            overlay.data[o] = 220;
            overlay.data[o + 1] = 60;
            overlay.data[o + 2] = 60;
            overlay.data[o + 3] = 55;
          }
        }
      }
      // Upscale mask onto display canvas.
      const tmp = document.createElement("canvas");
      tmp.width = mw;
      tmp.height = mh;
      tmp.getContext("2d").putImageData(overlay, 0, 0);
      ctx.drawImage(tmp, 0, 0, w, h);
    }

    // Center + thirds
    ctx.strokeStyle = "rgba(255,255,255,0.28)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, h);
    ctx.stroke();

    const x1 = w / 3;
    const x2 = (2 * w) / 3;
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x1, 0);
    ctx.lineTo(x1, h);
    ctx.moveTo(x2, 0);
    ctx.lineTo(x2, h);
    ctx.stroke();

    if (!metrics) return;

    const barY = h - 34;
    const barW = w / 3 - 10;
    const values = [metrics.leftClear, metrics.centerClear, metrics.rightClear];
    const labels = ["L", "C", "R"];
    for (let i = 0; i < 3; i += 1) {
      const x = i * (w / 3) + 5;
      ctx.fillStyle = "rgba(10,14,20,0.7)";
      ctx.fillRect(x, barY, barW, 22);
      ctx.fillStyle = values[i] < 0.12 ? "rgba(220,80,80,0.95)" : "rgba(61,186,138,0.95)";
      ctx.fillRect(x, barY, barW * Math.max(0, Math.min(1, values[i] * 2.2)), 22);
      ctx.strokeStyle = "rgba(255,255,255,0.25)";
      ctx.strokeRect(x, barY, barW, 22);
      ctx.fillStyle = "#e8eef4";
      ctx.font = "600 11px system-ui, sans-serif";
      ctx.fillText(
        `${labels[i]} ${(values[i] * 100).toFixed(0)}%`,
        x + 6,
        barY + 15
      );
    }

    if (decision) {
      ctx.fillStyle = "rgba(8,12,18,0.78)";
      ctx.fillRect(8, 8, Math.min(w - 16, 320), 28);
      ctx.fillStyle = "#cfe8d9";
      ctx.font = "600 13px system-ui, sans-serif";
      ctx.fillText(`${decision.cmd}:${decision.turn ?? 0}  ${decision.detail}`, 14, 27);
    }
  }
}
