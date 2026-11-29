/** Camera + COCO-SSD person detection. */

export class PersonVision {
  constructor(videoEl, canvasEl) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.model = null;
    this.stream = null;
    this.running = false;
    this._loopId = 0;
    this.lastPerson = null;
    this.onFrame = null;
  }

  get ready() {
    return Boolean(this.stream && this.model);
  }

  async startCamera() {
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
    this._fitCanvas();
  }

  async loadModel() {
    if (this.model) return;
    await tf.ready();
    this.model = await cocoSsd.load({ base: "lite_mobilenet_v2" });
  }

  stopCamera() {
    this.stopDetect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.lastPerson = null;
  }

  startDetect() {
    if (!this.ready || this.running) return;
    this.running = true;
    this._tick();
  }

  stopDetect() {
    this.running = false;
    cancelAnimationFrame(this._loopId);
  }

  _fitCanvas() {
    const w = this.video.videoWidth || 640;
    const h = this.video.videoHeight || 480;
    this.canvas.width = w;
    this.canvas.height = h;
  }

  async _tick() {
    if (!this.running) return;
    this._fitCanvas();
    const w = this.canvas.width;
    const h = this.canvas.height;

    let person = null;
    try {
      const preds = await this.model.detect(this.video, 8, 0.45);
      const people = preds.filter((p) => p.class === "person");
      if (people.length) {
        people.sort(
          (a, b) => b.bbox[2] * b.bbox[3] - a.bbox[2] * a.bbox[3]
        );
        const [x, y, bw, bh] = people[0].bbox;
        person = {
          x,
          y,
          w: bw,
          h: bh,
          cx: (x + bw / 2) / w,
          cy: (y + bh / 2) / h,
          heightRatio: bh / h,
          score: people[0].score,
        };
      }
    } catch {
      /* keep previous frame decision empty on transient errors */
    }

    this.lastPerson = person;
    this._draw(person);
    this.onFrame?.(person);

    this._loopId = requestAnimationFrame(() => this._tick());
  }

  _draw(person) {
    const { ctx, canvas } = this;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Center guide
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, h);
    ctx.stroke();

    if (!person) return;

    ctx.strokeStyle = "#3dba8a";
    ctx.lineWidth = 3;
    ctx.strokeRect(person.x, person.y, person.w, person.h);

    ctx.fillStyle = "rgba(61,186,138,0.85)";
    ctx.beginPath();
    ctx.arc(person.cx * w, person.cy * h, 6, 0, Math.PI * 2);
    ctx.fill();
  }
}
