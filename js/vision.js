/**
 * Camera + MoveNet pose tracking, with mount rotation support.
 *
 * Follows body keypoints (legs/hips count) — not faces. Useful when the car
 * is on the ground and the camera mostly sees legs.
 */

const ROTATION_KEY = "followme.camRotation";
const MIRROR_KEY = "followme.camMirror";

const KEYPOINT_MIN_SCORE = 0.22;
const MIN_VISIBLE_POINTS = 2;

const LOWER_BODY = new Set([
  "left_hip",
  "right_hip",
  "left_knee",
  "right_knee",
  "left_ankle",
  "right_ankle",
]);

const TORSO = new Set([
  "left_shoulder",
  "right_shoulder",
  "left_hip",
  "right_hip",
]);

const SKELETON = [
  ["left_shoulder", "right_shoulder"],
  ["left_shoulder", "left_elbow"],
  ["left_elbow", "left_wrist"],
  ["right_shoulder", "right_elbow"],
  ["right_elbow", "right_wrist"],
  ["left_shoulder", "left_hip"],
  ["right_shoulder", "right_hip"],
  ["left_hip", "right_hip"],
  ["left_hip", "left_knee"],
  ["left_knee", "left_ankle"],
  ["right_hip", "right_knee"],
  ["right_knee", "right_ankle"],
];

const CENTER_PAIRS = [
  ["left_hip", "right_hip"],
  ["left_knee", "right_knee"],
  ["left_ankle", "right_ankle"],
  ["left_shoulder", "right_shoulder"],
];

export class PersonVision {
  constructor(videoEl, canvasEl) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.frame = document.createElement("canvas");
    this.frameCtx = this.frame.getContext("2d", { willReadFrequently: true });
    this.detector = null;
    this.stream = null;
    this.running = false;
    this._loopId = 0;
    this.lastPerson = null;
    this.onFrame = null;
    this.rotation = Number(localStorage.getItem(ROTATION_KEY) ?? 0);
    this.mirror = localStorage.getItem(MIRROR_KEY) === "1";
    if (![0, 90, 180, 270].includes(this.rotation)) this.rotation = 0;

    this.video.classList.add("cam-source");
  }

  get ready() {
    return Boolean(this.stream && this.detector);
  }

  /** @deprecated use detector — kept so app.js checks stay simple */
  get model() {
    return this.detector;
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
    if (this.detector) return;
    await tf.ready();
    this.detector = await poseDetection.createDetector(
      poseDetection.SupportedModels.MoveNet,
      {
        modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
        enableSmoothing: true,
      }
    );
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

  _visiblePoints(pose) {
    return (pose.keypoints || []).filter(
      (kp) => (kp.score ?? 0) >= KEYPOINT_MIN_SCORE
    );
  }

  _partsLabel(points) {
    const names = new Set(points.map((p) => p.name));
    const lower = [...LOWER_BODY].filter((n) => names.has(n)).length;
    const torso = [...TORSO].filter((n) => names.has(n)).length;
    const hasFace = ["nose", "left_eye", "right_eye", "left_ear", "right_ear"].some(
      (n) => names.has(n)
    );
    if (lower >= 2 && torso < 2 && !hasFace) return "legs";
    if (lower >= 2 && hasFace) return "full body";
    if (lower >= 2) return "lower body";
    if (torso >= 2) return "torso";
    if (hasFace) return "upper body";
    return "body";
  }

  _steerCenter(points, byName) {
    for (const [a, b] of CENTER_PAIRS) {
      const pa = byName.get(a);
      const pb = byName.get(b);
      if (pa && pb) {
        return { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
      }
    }
    let sx = 0;
    let sy = 0;
    for (const p of points) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / points.length, y: sy / points.length };
  }

  _personFromPose(pose) {
    const points = this._visiblePoints(pose);
    if (points.length < MIN_VISIBLE_POINTS) return null;

    const byName = new Map(points.map((p) => [p.name, p]));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let scoreSum = 0;
    for (const p of points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
      scoreSum += p.score ?? 0;
    }

    const pad = 12;
    const x = Math.max(0, minX - pad);
    const y = Math.max(0, minY - pad);
    const w = Math.min(this.frame.width, maxX + pad) - x;
    const h = Math.min(this.frame.height, maxY + pad) - y;
    const center = this._steerCenter(points, byName);

    return {
      x,
      y,
      w,
      h,
      cx: center.x / this.frame.width,
      cy: center.y / this.frame.height,
      heightRatio: h / this.frame.height,
      score: scoreSum / points.length,
      parts: this._partsLabel(points),
      pointCount: points.length,
      keypoints: points,
    };
  }

  async _tick() {
    if (!this.running) return;
    this._fitCanvases();

    let person = null;
    try {
      this._drawUprightFrame();
      const poses = await this.detector.estimatePoses(this.frame, {
        maxPoses: 1,
        flipHorizontal: false,
      });
      if (poses[0]) person = this._personFromPose(poses[0]);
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

    const byName = new Map(person.keypoints.map((p) => [p.name, p]));
    ctx.strokeStyle = "rgba(61,186,138,0.85)";
    ctx.lineWidth = 3;
    for (const [a, b] of SKELETON) {
      const pa = byName.get(a);
      const pb = byName.get(b);
      if (!pa || !pb) continue;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }

    for (const p of person.keypoints) {
      ctx.fillStyle = LOWER_BODY.has(p.name)
        ? "#e0a34a"
        : "rgba(61,186,138,0.95)";
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = "#3dba8a";
    ctx.lineWidth = 2;
    ctx.strokeRect(person.x, person.y, person.w, person.h);

    ctx.fillStyle = "rgba(74,159,216,0.95)";
    ctx.beginPath();
    ctx.arc(person.cx * w, person.cy * h, 7, 0, Math.PI * 2);
    ctx.fill();
  }
}
