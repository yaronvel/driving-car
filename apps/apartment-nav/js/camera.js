export class CameraPreview {
  constructor(videoEl, canvasEl) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.stream = null;
    this.running = false;
    this.timer = 0;
    this.onTick = null;
    this.intervalMs = 500;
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
    this.onTick?.({
      at: performance.now(),
      width: this.canvas.width,
      height: this.canvas.height,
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
}
