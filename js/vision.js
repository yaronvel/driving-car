/**
 * Camera + MoveNet pose tracking.
 * - Any visible body keypoint counts as a target (face, torso, or legs).
 * - Auto-tries rotation + H/V flips once per camera session, then locks.
 * - Throttled low-res inference to reduce phone freezes.
 */

const ROTATION_KEY = "followme.camRotation";
const MIRROR_KEY = "followme.camMirror";
const FLIP_V_KEY = "followme.camFlipV";
const AUTO_ORIENT_KEY = "followme.autoOrient";

const KEYPOINT_MIN_SCORE = 0.04;
const KEYPOINT_WEAK_SCORE = 0.015;
const MIN_VISIBLE_POINTS = 1;
const DETECT_INTERVAL_IDLE_MS = 1000;
const DETECT_INTERVAL_ACTIVE_MS = 220;
const INFER_MAX_SIDE = 256;

const LOWER_BODY = new Set([
  "left_hip",
  "right_hip",
  "left_knee",
  "right_knee",
  "left_ankle",
  "right_ankle",
]);

const FACE = new Set([
  "nose",
  "left_eye",
  "right_eye",
  "left_ear",
  "right_ear",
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
  ["left_eye", "right_eye"],
];

function buildOrientations() {
  const out = [];
  for (const rotation of [0, 90, 180, 270]) {
    for (const mirror of [false, true]) {
      for (const flipV of [false, true]) {
        out.push({ rotation, mirror, flipV });
      }
    }
  }
  return out;
}

const ORIENTATIONS = buildOrientations();

export class PersonVision {
  constructor(videoEl, canvasEl) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.view = document.createElement("canvas");
    this.viewCtx = this.view.getContext("2d");
    this.infer = document.createElement("canvas");
    this.inferCtx = this.infer.getContext("2d", { willReadFrequently: true });
    this.detector = null;
    this.stream = null;
    this.running = false;
    this.busy = false;
    this._timer = 0;
    this.lastPerson = null;
    this.onFrame = null;
    this.onStatus = null;

    this.rotation = Number(localStorage.getItem(ROTATION_KEY) ?? 0);
    this.mirror = localStorage.getItem(MIRROR_KEY) === "1";
    this.flipV = localStorage.getItem(FLIP_V_KEY) === "1";
    this.autoOrient = localStorage.getItem(AUTO_ORIENT_KEY) !== "0";
    if (![0, 90, 180, 270].includes(this.rotation)) this.rotation = 0;

    this._scanning = false;
    this._scanIndex = 0;
    this._bestScan = null;
    /** After first successful auto-orient lock this camera session, never rescan. */
    this._orientationLocked = false;
    /** Idle ≈ 1s between looks; active (driving/search) faster. */
    this.detectIntervalMs = DETECT_INTERVAL_IDLE_MS;

    this.video.classList.add("cam-source");
  }

  setDetectInterval(ms) {
    this.detectIntervalMs = Math.max(120, Number(ms) || DETECT_INTERVAL_IDLE_MS);
  }

  setActiveTracking(active) {
    this.setDetectInterval(
      active ? DETECT_INTERVAL_ACTIVE_MS : DETECT_INTERVAL_IDLE_MS
    );
  }

  get ready() {
    return Boolean(this.stream && this.detector);
  }

  get model() {
    return this.detector;
  }

  get orientationLabel() {
    const bits = [`${this.rotation}°`];
    if (this.mirror) bits.push("flip horizontal");
    if (this.flipV) bits.push("flip vertical");
    return bits.join(", ");
  }

  setRotation(deg) {
    const next = ((Number(deg) % 360) + 360) % 360;
    this.rotation = [0, 90, 180, 270].includes(next) ? next : 0;
    localStorage.setItem(ROTATION_KEY, String(this.rotation));
    this._scanning = false;
    this._orientationLocked = true;
  }

  setMirror(on) {
    this.mirror = Boolean(on);
    localStorage.setItem(MIRROR_KEY, this.mirror ? "1" : "0");
    this._scanning = false;
    this._orientationLocked = true;
  }

  setFlipV(on) {
    this.flipV = Boolean(on);
    localStorage.setItem(FLIP_V_KEY, this.flipV ? "1" : "0");
    this._scanning = false;
    this._orientationLocked = true;
  }

  setAutoOrient(on) {
    this.autoOrient = Boolean(on);
    localStorage.setItem(AUTO_ORIENT_KEY, this.autoOrient ? "1" : "0");
    if (!on) {
      this._scanning = false;
      this._orientationLocked = true;
    }
  }

  /**
   * Call when the user starts/restarts the camera: allow one auto-orient
   * pass, then remember that orientation for the rest of the session.
   * This is the ONLY way to unlock orientation after first recognition.
   */
  resetOrientationSession() {
    this._orientationLocked = false;
    this._bestScan = null;
    this._scanIndex = 0;
    if (this.autoOrient) {
      this._scanning = true;
    } else {
      this._scanning = false;
      this._orientationLocked = true;
    }
  }

  _lockOrientation(orient, person, statusText) {
    if (orient) this._applyOrientation(orient);
    this._scanning = false;
    this._orientationLocked = true;
    this._persistOrientation();
    if (person) {
      this.lastPerson = person;
      this._draw(person);
    }
    this.onStatus?.({
      kind: "lock",
      text: statusText,
    });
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
        width: { ideal: 320 },
        height: { ideal: 240 },
        frameRate: { ideal: 15, max: 20 },
      },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this._fitCanvases();
  }

  async loadModel() {
    if (this.detector) return;
    await tf.setBackend("webgl");
    await tf.ready();
    this.detector = await poseDetection.createDetector(
      poseDetection.SupportedModels.MoveNet,
      {
        modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
        enableSmoothing: false,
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
    this._schedule();
  }

  stopDetect() {
    this.running = false;
    this.busy = false;
    clearTimeout(this._timer);
    this._timer = 0;
    this.onFrame = null;
  }

  _schedule() {
    clearTimeout(this._timer);
    this._timer = 0;
    if (!this.running) return;
    this._timer = setTimeout(() => void this._tick(), this.detectIntervalMs);
  }

  _fitCanvases() {
    const vw = this.video.videoWidth || 320;
    const vh = this.video.videoHeight || 240;
    const swap = this.rotation === 90 || this.rotation === 270;
    const dw = swap ? vh : vw;
    const dh = swap ? vw : vh;

    if (this.view.width !== dw || this.view.height !== dh) {
      this.view.width = dw;
      this.view.height = dh;
    }
    if (this.canvas.width !== dw || this.canvas.height !== dh) {
      this.canvas.width = dw;
      this.canvas.height = dh;
    }

    const scale = Math.min(1, INFER_MAX_SIDE / Math.max(dw, dh));
    const iw = Math.max(16, Math.round(dw * scale));
    const ih = Math.max(16, Math.round(dh * scale));
    if (this.infer.width !== iw || this.infer.height !== ih) {
      this.infer.width = iw;
      this.infer.height = ih;
    }
  }

  _drawTransformed(targetCtx, tw, th, srcW, srcH) {
    const ctx = targetCtx;
    ctx.save();
    ctx.clearRect(0, 0, tw, th);

    // Map sensor → upright view with optional H/V flips.
    switch (this.rotation) {
      case 90:
        ctx.translate(tw, 0);
        ctx.rotate(Math.PI / 2);
        break;
      case 180:
        ctx.translate(tw, th);
        ctx.rotate(Math.PI);
        break;
      case 270:
        ctx.translate(0, th);
        ctx.rotate(-Math.PI / 2);
        break;
      default:
        break;
    }

    // After rotation, drawing space is srcW x srcH.
    if (this.mirror) {
      ctx.translate(srcW, 0);
      ctx.scale(-1, 1);
    }
    if (this.flipV) {
      ctx.translate(0, srcH);
      ctx.scale(1, -1);
    }

    ctx.drawImage(this.video, 0, 0, srcW, srcH);
    ctx.restore();
  }

  _applyOrientation(o) {
    this.rotation = o.rotation;
    this.mirror = o.mirror;
    this.flipV = o.flipV;
  }

  _persistOrientation() {
    localStorage.setItem(ROTATION_KEY, String(this.rotation));
    localStorage.setItem(MIRROR_KEY, this.mirror ? "1" : "0");
    localStorage.setItem(FLIP_V_KEY, this.flipV ? "1" : "0");
  }

  _visiblePoints(pose) {
    const kps = pose.keypoints || [];
    const strong = kps.filter((kp) => (kp.score ?? 0) >= KEYPOINT_MIN_SCORE);
    if (strong.length) return strong;

    // Very liberal: weak lower-body scraps still count (close-range legs).
    const weakLegs = kps.filter(
      (kp) => LOWER_BODY.has(kp.name) && (kp.score ?? 0) >= KEYPOINT_WEAK_SCORE
    );
    if (weakLegs.length) return weakLegs;

    const sorted = [...kps].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    if (sorted[0] && (sorted[0].score ?? 0) >= KEYPOINT_WEAK_SCORE) {
      return [sorted[0]];
    }
    return [];
  }

  _partsLabel(points) {
    const names = new Set(points.map((p) => p.name));
    const lower = [...LOWER_BODY].filter((n) => names.has(n)).length;
    const face = [...FACE].filter((n) => names.has(n)).length;
    const named = points[0]?.name?.replaceAll("_", " ") || "body";
    if (points.length === 1) return named;
    if (lower >= 1 && face >= 1) return "body";
    if (lower >= 1) return "legs";
    if (face >= 1) return "face";
    return "body";
  }

  _steerCenter(points, byName) {
    // Prefer legs/hips when present — common when the car is close.
    const lowerPts = points.filter((p) => LOWER_BODY.has(p.name));
    const pool = lowerPts.length ? lowerPts : points;
    const lowerByName = new Map(pool.map((p) => [p.name, p]));

    for (const [a, b] of CENTER_PAIRS) {
      const pa = lowerByName.get(a) || byName.get(a);
      const pb = lowerByName.get(b) || byName.get(b);
      if (pa && pb && (LOWER_BODY.has(a) || lowerPts.length === 0)) {
        return { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
      }
    }

    let best = pool[0];
    for (const p of pool) {
      if ((p.score ?? 0) > (best.score ?? 0)) best = p;
    }
    return { x: best.x, y: best.y };
  }

  _personFromPose(pose, spaceW, spaceH) {
    const points = this._visiblePoints(pose);
    if (points.length < MIN_VISIBLE_POINTS) return null;

    // Scale keypoints from infer space → view space if needed.
    const sx = this.view.width / spaceW;
    const sy = this.view.height / spaceH;
    const scaled = points.map((p) => ({
      ...p,
      x: p.x * sx,
      y: p.y * sy,
    }));

    const byName = new Map(scaled.map((p) => [p.name, p]));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let scoreSum = 0;
    for (const p of scaled) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
      scoreSum += p.score ?? 0;
    }

    // Generous pad so a single ankle/face still has a usable box.
    const pad = scaled.length <= 2 ? 48 : 16;
    const x = Math.max(0, minX - pad);
    const y = Math.max(0, minY - pad);
    const w = Math.min(this.view.width, maxX + pad) - x;
    const h = Math.min(this.view.height, maxY + pad) - y;
    const center = this._steerCenter(scaled, byName);

    return {
      x,
      y,
      w,
      h,
      cx: center.x / this.view.width,
      cy: center.y / this.view.height,
      heightRatio: Math.max(h / this.view.height, w / this.view.width),
      score: scoreSum / scaled.length,
      parts: this._partsLabel(scaled),
      pointCount: scaled.length,
      keypoints: scaled,
      orientation: this.orientationLabel,
    };
  }

  async _estimate() {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return null;

    this._fitCanvases();
    this._drawTransformed(this.viewCtx, this.view.width, this.view.height, vw, vh);
    this.inferCtx.drawImage(
      this.view,
      0,
      0,
      this.view.width,
      this.view.height,
      0,
      0,
      this.infer.width,
      this.infer.height
    );

    let poses;
    if (typeof tf !== "undefined" && tf.engine) {
      tf.engine().startScope();
      try {
        poses = await this.detector.estimatePoses(this.infer, {
          maxPoses: 1,
          flipHorizontal: false,
        });
      } finally {
        tf.engine().endScope();
      }
    } else {
      poses = await this.detector.estimatePoses(this.infer, {
        maxPoses: 1,
        flipHorizontal: false,
      });
    }

    if (!poses?.[0]) return null;
    return this._personFromPose(poses[0], this.infer.width, this.infer.height);
  }

  async _tick() {
    if (!this.running) return;
    if (this.busy) {
      this._schedule();
      return;
    }
    this.busy = true;

    try {
      // Until first lock after camera connect: keep scanning orientations.
      const needsScan = this.autoOrient && !this._orientationLocked;
      if (needsScan) {
        this._scanning = true;
        const orient = ORIENTATIONS[this._scanIndex % ORIENTATIONS.length];
        this._applyOrientation(orient);
        this.onStatus?.({
          kind: "scan",
          text: `scanning orientation ${this._scanIndex + 1} of ${ORIENTATIONS.length}: ${this.orientationLabel}`,
        });

        const person = await this._estimate();
        this._draw(person);

        if (person) {
          const rank = person.pointCount * 10 + person.score;
          if (!this._bestScan || rank > this._bestScan.rank) {
            this._bestScan = { orient: { ...orient }, person, rank };
          }
          this._lockOrientation(
            orient,
            person,
            `locked orientation ${this.orientationLabel}, saw ${person.parts}. remembering until camera restart`
          );
          this.onFrame?.(person);
        } else {
          this._scanIndex += 1;
          if (this._scanIndex >= ORIENTATIONS.length) {
            if (this._bestScan) {
              this._lockOrientation(
                this._bestScan.orient,
                this._bestScan.person,
                `locked orientation ${this.orientationLabel}. remembering until camera restart`
              );
              this.onFrame?.(this._bestScan.person);
            } else {
              this._scanIndex = 0;
              this._bestScan = null;
              this.onStatus?.({
                kind: "search",
                text: "no body parts yet, still scanning orientations",
              });
              this.onFrame?.(null);
            }
          } else {
            this.onFrame?.(null);
          }
        }
      } else {
        const person = await this._estimate();
        this._draw(person);
        this.lastPerson = person;
        // Manual orientation mode: freeze once we see someone.
        if (person && !this._orientationLocked && !this.autoOrient) {
          this._lockOrientation(
            null,
            person,
            `locked orientation ${this.orientationLabel}, saw ${person.parts}. remembering until camera restart`
          );
        }
        this.onFrame?.(person);
      }
    } catch (err) {
      if (this.running) {
        this.onStatus?.({
          kind: "error",
          text: `vision error ${err?.message || "unknown"}`,
        });
      }
    } finally {
      this.busy = false;
      if (this.running) this._schedule();
    }
  }

  _draw(person) {
    const { ctx, canvas, view } = this;
    const w = canvas.width;
    const h = canvas.height;
    if (!w || !h) return;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(view, 0, 0);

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
        : FACE.has(p.name)
          ? "#4a9fd8"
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
