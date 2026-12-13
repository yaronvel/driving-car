const OPENCV_JS = new URL("../vendor/opencv.js", import.meta.url).href;
const OPENCV_WASM = new URL("../vendor/opencv_js.wasm", import.meta.url).href;
const WORKER_URL = new URL("./wallFlowWorker.js", import.meta.url).href;

const statusEl = document.getElementById("status");
const fileA = document.getElementById("file-a");
const fileB = document.getElementById("file-b");
const previewA = document.getElementById("preview-a");
const previewB = document.getElementById("preview-b");
const hintA = document.getElementById("hint-a");
const hintB = document.getElementById("hint-b");
const btnRun = document.getElementById("btn-run");
const btnClear = document.getElementById("btn-clear");
const resultEl = document.getElementById("result");
const flowCanvas = document.getElementById("flow");
const outEl = document.getElementById("out");

/** @type {{ rgba: Uint8ClampedArray, width: number, height: number } | null} */
let imageA = null;
/** @type {{ rgba: Uint8ClampedArray, width: number, height: number } | null} */
let imageB = null;

let worker = null;
let ready = false;
let seq = 1;
/** @type {Map<number, { resolve: Function, reject: Function }>} */
const pending = new Map();

function setStatus(text, state) {
  statusEl.textContent = text;
  if (state) statusEl.dataset.state = state;
  else delete statusEl.dataset.state;
}

function updateButtons() {
  btnRun.disabled = !(ready && imageA && imageB);
  btnClear.disabled = !(imageA || imageB || !resultEl.hidden);
}

function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const maxSide = 1600;
      let w = img.naturalWidth;
      let h = img.naturalHeight;
      const scale = Math.min(1, maxSide / Math.max(w, h));
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve({
        rgba: data,
        width: w,
        height: h,
        previewUrl: c.toDataURL("image/jpeg", 0.85),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image"));
    };
    img.src = url;
  });
}

async function onPick(which, file) {
  if (!file) return;
  try {
    setStatus("Decoding photo " + which + "…");
    const decoded = await loadImageFile(file);
    if (which === "A") {
      imageA = decoded;
      previewA.src = decoded.previewUrl;
      previewA.hidden = false;
      hintA.hidden = true;
    } else {
      imageB = decoded;
      previewB.src = decoded.previewUrl;
      previewB.hidden = false;
      hintB.hidden = true;
    }
    setStatus(ready ? "Ready — take both photos, then run." : "Loading OpenCV…", ready ? "ready" : undefined);
    updateButtons();
  } catch (e) {
    setStatus(String(e.message || e), "error");
  }
}

function bootWorker() {
  worker = new Worker(WORKER_URL);
  worker.onmessage = (ev) => {
    const msg = ev.data || {};
    if (msg.type === "status") {
      setStatus(msg.text);
      return;
    }
    if (msg.type === "ready") {
      ready = true;
      setStatus("Ready — take both photos, then run.", "ready");
      updateButtons();
      return;
    }
    if (msg.type === "result") {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      p.resolve(msg);
      return;
    }
    if (msg.type === "error") {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        p.reject(new Error(msg.message || "Worker error"));
      } else {
        setStatus(msg.message || "Worker error", "error");
      }
    }
  };
  worker.onerror = (err) => {
    setStatus(err.message || "Worker failed", "error");
  };
  worker.postMessage({
    type: "boot",
    opencvJsUrl: OPENCV_JS,
    wasmUrl: OPENCV_WASM,
  });
}

function estimate() {
  if (!worker || !imageA || !imageB) return Promise.reject(new Error("Not ready"));
  const id = seq++;
  const bufferA = imageA.rgba.buffer.slice(
    imageA.rgba.byteOffset,
    imageA.rgba.byteOffset + imageA.rgba.byteLength
  );
  const bufferB = imageB.rgba.buffer.slice(
    imageB.rgba.byteOffset,
    imageB.rgba.byteOffset + imageB.rgba.byteLength
  );
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("Estimate timeout (60s)"));
    }, 60000);
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    worker.postMessage(
      {
        type: "estimate",
        id,
        bufferA,
        widthA: imageA.width,
        heightA: imageA.height,
        bufferB,
        widthB: imageB.width,
        heightB: imageB.height,
      },
      [bufferA, bufferB]
    );
  });
}

function showResult(msg) {
  const w = msg.width;
  const h = msg.height;
  const pixels = new Uint8ClampedArray(msg.plot);
  flowCanvas.width = w;
  flowCanvas.height = h;
  const ctx = flowCanvas.getContext("2d");
  ctx.putImageData(new ImageData(pixels, w, h), 0, 0);
  outEl.textContent = msg.text || "(no text)";
  resultEl.hidden = false;
}

fileA.addEventListener("change", () => onPick("A", fileA.files?.[0]));
fileB.addEventListener("change", () => onPick("B", fileB.files?.[0]));

btnRun.addEventListener("click", async () => {
  btnRun.disabled = true;
  try {
    setStatus("Running wall_flow…");
    const msg = await estimate();
    showResult(msg);
    setStatus("Done.", "ready");
  } catch (e) {
    setStatus(String(e.message || e), "error");
  } finally {
    updateButtons();
  }
});

btnClear.addEventListener("click", () => {
  imageA = null;
  imageB = null;
  fileA.value = "";
  fileB.value = "";
  previewA.hidden = true;
  previewB.hidden = true;
  previewA.removeAttribute("src");
  previewB.removeAttribute("src");
  hintA.hidden = false;
  hintB.hidden = false;
  resultEl.hidden = true;
  outEl.textContent = "";
  flowCanvas.width = 0;
  flowCanvas.height = 0;
  setStatus(ready ? "Ready — take both photos, then run." : "Loading OpenCV…", ready ? "ready" : undefined);
  updateButtons();
});

bootWorker();
updateButtons();
