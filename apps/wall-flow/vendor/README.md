# OpenCV vendor copy

From `@techstark/opencv-js@4.10.0-release.1`, split for mobile:

- `opencv.js` — JS glue (~220KB)
- `opencv_js.wasm` — WASM binary (~7.3MB)

Same-origin files so Android/iOS can cache downloads and compiled WASM.
Do not load via `blob:` URLs.

`opencvLoader.js` sets `self.__OPENCV_WASM_URL` so the WASM path works even when
`document.currentScript` is missing in some WebViews.
