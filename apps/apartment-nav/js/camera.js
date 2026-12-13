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
    // Larger sample for OpenCV optical flow; still modest for phone realtime.
    this.sampleWidth = 320;
    this.sampleHeight = 240;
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
    this.drawOverlay();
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

  drawOverlay() {
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.ctx.clearRect(0, 0, w, h);
    this.ctx.strokeStyle = "rgba(255,255,255,0.28)";
    this.ctx.lineWidth = 2;
    this.ctx.beginPath();
    this.ctx.moveTo(w / 2, 0);
    this.ctx.lineTo(w / 2, h);
    this.ctx.stroke();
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
    this.drawOverlay();
    if (!metrics) return;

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

    const barY = h - 30;
    const barW = w / 3 - 10;
    const values = [metrics.leftClear, metrics.centerClear, metrics.rightClear];
    for (let i = 0; i < 3; i += 1) {
      const x = i * (w / 3) + 5;
      ctx.fillStyle = "rgba(10,14,20,0.6)";
      ctx.fillRect(x, barY, barW, 18);
      ctx.fillStyle = "rgba(61,186,138,0.9)";
      ctx.fillRect(x, barY, barW * values[i], 18);
      ctx.strokeStyle = "rgba(255,255,255,0.2)";
      ctx.strokeRect(x, barY, barW, 18);
    }

    if (decision) {
      ctx.fillStyle = "rgba(8,12,18,0.72)";
      ctx.fillRect(8, 8, Math.min(w - 16, 260), 26);
      ctx.fillStyle = "#cfe8d9";
      ctx.font = "600 13px system-ui, sans-serif";
      ctx.fillText(`${decision.cmd}  ${decision.detail}`, 14, 26);
    }
  }
}
