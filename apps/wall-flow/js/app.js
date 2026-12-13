const CACHE = "0.1.2";
const OPENCV_JS = new URL("../vendor/opencv.js", import.meta.url).href;
const OPENCV_WASM = new URL("../vendor/opencv_js.wasm", import.meta.url).href;
const WORKER_URL = new URL("./wallFlowWorker.js?v=" + CACHE, import.meta.url).href;

const statusEl = document.getElementById("status");
const fileA = document.getElementById("file-a");
const fileB = document.getElementById("file-b");
const previewA = document.getElementById("preview-a");
const previewB = document.getElementById("preview-b");
const hintA = document.getElementById("hint-a");
const hintB = document.getElementById("hint-b");
const btnRun = document.getElementById("btn-run");
const btnClear = document.getElementById("btn-clear");
const btnSample = document.getElementById("btn-sample");
const resultEl = document.getElementById("result");
const flowCanvas = document.getElementById("flow");
const outEl = document.getElementById("out");

/** @type {{ fileBytes: ArrayBuffer, previewUrl: string, width: number, height: number } | null} */
let imageA = null;
/** @type {{ fileBytes: ArrayBuffer, previewUrl: string, width: number, height: number } | null} */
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
  if (btnSample) btnSample.disabled = !ready;
}

async function decodeForPreview(fileOrBlob) {
  const url = URL.createObjectURL(fileOrBlob);
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("Could not decode image"));
      im.src = url;
    });
    const c = document.createElement("canvas");
    const maxSide = 640;
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return {
      previewUrl: c.toDataURL("image/jpeg", 0.8),
      width: img.naturalWidth,
      height: img.naturalHeight,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadImageFile(file) {
  const fileBytes = await file.arrayBuffer();
  const preview = await decodeForPreview(new Blob([fileBytes], { type: file.type || "image/jpeg" }));
  return {
    fileBytes,
    previewUrl: preview.previewUrl,
    width: preview.width,
    height: preview.height,
  };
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
    setStatus(
      ready ? "Ready — take both photos, then run." : "Loading OpenCV…",
      ready ? "ready" : undefined
    );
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
  // Copy buffers so we can re-run without re-picking.
  const fileA = imageA.fileBytes.slice(0);
  const fileB = imageB.fileBytes.slice(0);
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
    worker.postMessage({ type: "estimate", id, fileA, fileB }, [fileA, fileB]);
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

async function loadSamplePair() {
  setStatus("Loading sample 3.jpg / 4.jpg…");
  const [ra, rb] = await Promise.all([
    fetch(new URL("../samples/3.jpg", import.meta.url).href),
    fetch(new URL("../samples/4.jpg", import.meta.url).href),
  ]);
  if (!ra.ok || !rb.ok) throw new Error("Could not fetch sample images");
  const ba = await ra.blob();
  const bb = await rb.blob();
  await onPick("A", new File([ba], "3.jpg", { type: "image/jpeg" }));
  await onPick("B", new File([bb], "4.jpg", { type: "image/jpeg" }));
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
  setStatus(
    ready ? "Ready — take both photos, then run." : "Loading OpenCV…",
    ready ? "ready" : undefined
  );
  updateButtons();
});

if (btnSample) {
  btnSample.addEventListener("click", async () => {
    btnSample.disabled = true;
    try {
      await loadSamplePair();
      if (ready && imageA && imageB) {
        setStatus("Running sample 3.jpg → 4.jpg…");
        const msg = await estimate();
        showResult(msg);
        setStatus("Done (sample 3.jpg / 4.jpg).", "ready");
      }
    } catch (e) {
      setStatus(String(e.message || e), "error");
    } finally {
      updateButtons();
    }
  });
}

bootWorker();
updateButtons();
