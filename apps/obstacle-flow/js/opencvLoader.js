/**
 * Load single-thread OpenCV.js WASM and verify required APIs.
 */

const OPENCV_URL = "https://docs.opencv.org/4.x/opencv.js";

const REQUIRED = [
  "Mat",
  "matFromImageData",
  "cvtColor",
  "goodFeaturesToTrack",
  "calcOpticalFlowPyrLK",
  "findHomography",
  "Size",
  "TermCriteria",
  "COLOR_RGBA2GRAY",
  "TERM_CRITERIA_EPS",
  "TERM_CRITERIA_COUNT",
];

let loadPromise = null;

export function loadOpenCv() {
  if (loadPromise) return loadPromise;
  loadPromise = new Promise((resolve, reject) => {
    if (window.cv && window.cv.Mat) {
      const missing = verifyApis(window.cv);
      if (missing.length) {
        reject(new Error(`OpenCV חסר פונקציות: ${missing.join(", ")}`));
        return;
      }
      resolve(window.cv);
      return;
    }

    const prev = window.Module;
    window.Module = {
      ...(prev || {}),
      onRuntimeInitialized() {
        try {
          prev?.onRuntimeInitialized?.();
        } catch {
          // ignore
        }
        const cv = window.cv;
        const missing = verifyApis(cv);
        if (missing.length) {
          reject(new Error(`OpenCV חסר פונקציות: ${missing.join(", ")}`));
          return;
        }
        resolve(cv);
      },
    };

    const s = document.createElement("script");
    s.async = true;
    s.src = OPENCV_URL;
    s.onerror = () => reject(new Error("טעינת OpenCV.js נכשלה (רשת / CDN)"));
    document.head.appendChild(s);

    // Newer opencv.js may expose Promise-typed cv
    const poll = setInterval(() => {
      if (window.cv && typeof window.cv.then === "function") {
        clearInterval(poll);
        window.cv.then((cv) => {
          window.cv = cv;
          const missing = verifyApis(cv);
          if (missing.length) {
            reject(new Error(`OpenCV חסר פונקציות: ${missing.join(", ")}`));
            return;
          }
          resolve(cv);
        }).catch((e) => reject(e));
      } else if (window.cv && window.cv.Mat) {
        clearInterval(poll);
        const missing = verifyApis(window.cv);
        if (missing.length) {
          reject(new Error(`OpenCV חסר פונקציות: ${missing.join(", ")}`));
          return;
        }
        resolve(window.cv);
      }
    }, 100);

    setTimeout(() => {
      clearInterval(poll);
      if (!(window.cv && window.cv.Mat)) {
        reject(new Error("פסק זמן בטעינת OpenCV.js"));
      }
    }, 60000);
  });
  return loadPromise;
}

function verifyApis(cv) {
  if (!cv) return REQUIRED.slice();
  return REQUIRED.filter((name) => typeof cv[name] === "undefined");
}

export function safeDelete(mat) {
  try {
    mat?.delete?.();
  } catch {
    // ignore
  }
}
