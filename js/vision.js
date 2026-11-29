/** Camera + COCO-SSD person detection, with mount rotation support. */

const ROTATION_KEY = "followme.camRotation";
const MIRROR_KEY = "followme.camMirror";

export class PersonVision {
  constructor(videoEl, canvasEl) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.frame = document.createElement("canvas");
    this.frameCtx = this.frame.getContext("2d", { willReadFrequently: true });
    this.model = null;
    this.stream = null;
    this.running = false;
    this._loopId = 0;
    this.lastPerson = null;
    this.onFrame = null;
    this.rotation = Number(localStorage.getItem(ROTATION_KEY) ?? 0);
    this.mirror = localStorage.getItem(MIRROR_KEY) === "1";
    if (![0, 90, 180, 270].includes(this.rotation)) this.rotation = 0;

    // Video is only a capture source; we show the upright corrected frame.
    this.video.classList.add("cam-source");
  }

  get ready() {
    return Boolean(this.stream && this.model);
  }

  setRotation(deg) {
    const next = ((Number(deg) % 360) + 360) % 360;
    this.rotation = [0, 90, 180, 270].includes(next) ? next : 0;
    localStorage.setItem(ROTATION_KEY, String(this.rotation));
  }

  setMirror(on) {
    this.mirror = Boolean(on);
    localStorage.setItem(MIRROR_KEY, this.mirror ? "1" : "0");
  }

  cycleRotation() {
    this.setRotation((this.rotation + 90) % 360);
    return this.rotation;
  }

  async startCamera() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "user" },
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this._fitCanvases();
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

  _fitCanvases() {
    const vw = this.video.videoWidth || 640;
    const vh = this.video.videoHeight || 480;
    const swap = this.rotation === 90 || this.rotation === 270;
    const dw = swap ? vh : vw;
    const dh = swap ? vw : vh;

    if (this.frame.width !== dw || this.frame.height !== dh) {
      this.frame.width = dw;
      this.frame.height = dh;
    }
    if (this.canvas.width !== dw || this.canvas.height !== dh) {
      this.canvas.width = dw;
      this.canvas.height = dh;
    }
  }

  /** Sensor frame → upright (+ optional mirror) process canvas. */
  _drawUprightFrame() {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    const ctx = this.frameCtx;
    const dw = this.frame.width;
    const dh = this.frame.height;

    ctx.save();
    ctx.clearRect(0, 0, dw, dh);

    switch (this.rotation) {
      case 90:
        ctx.translate(dw, 0);
        ctx.rotate(Math.PI / 2);
        break;
      case 180:
        ctx.translate(dw, dh);
        ctx.rotate(Math.PI);
        break;
      case 270:
        ctx.translate(0, dh);
        ctx.rotate(-Math.PI / 2);
        break;
      default:
        break;
    }

    if (this.mirror) {
      ctx.translate(vw, 0);
      ctx.scale(-1, 1);
    }

    ctx.drawImage(this.video, 0, 0, vw, vh);
    ctx.restore();
  }

  async _tick() {
    if (!this.running) return;
    this._fitCanvases();

    let person = null;
    try {
      this._drawUprightFrame();
      const preds = await this.model.detect(this.frame, 8, 0.4);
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
          cx: (x + bw / 2) / this.frame.width,
          cy: (y + bh / 2) / this.frame.height,
          heightRatio: bh / this.frame.height,
          score: people[0].score,
        };
      }
    } catch {
      /* keep going on transient errors */
    }

    this.lastPerson = person;
    this._draw(person);
    this.onFrame?.(person);

    this._loopId = requestAnimationFrame(() => this._tick());
  }

  _draw(person) {
    const { ctx, canvas, frame } = this;
    const w = canvas.width;
    const h = canvas.height;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(frame, 0, 0);

    ctx.strokeStyle = "rgba(255,255,255,0.35)";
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
