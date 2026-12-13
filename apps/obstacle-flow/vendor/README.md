# OpenCV vendor copy

`opencv.js` (~10MB) from `@techstark/opencv-js@4.10.0-release.1`.

Served from the same origin as the app so iOS/WebKit can reuse its WASM compile cache.
Do not load this via `blob:` URLs — that forces a full recompile every time.
