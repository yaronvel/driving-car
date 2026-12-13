# Obstacle Flow — optical-flow obstacle detection

English UI, landscape-first debug app for the driving-car project.

**Live:** https://yaronvel.github.io/driving-car/apps/obstacle-flow/

## What it does

Two algorithms (selectable):

1. **Floor color (legacy)** — apartment-nav luminance/edge free-space heuristic.
2. **Optical flow (new)** — OpenCV.js pipeline:
   - Shi-Tomasi (`goodFeaturesToTrack`) on a spatial grid
   - Sparse Lucas–Kanade (`calcOpticalFlowPyrLK`)
   - Floor-priority RANSAC homography (`findHomography`)
   - Plane + parallax residuals → floor / obstacle / uncertain
   - Optional TTC from local expansion when translating
   - 10 navigation sectors: `CLEAR` | `BLOCKED` | `UNKNOWN`

**Handheld walk-debug** needs no BLE/car. Tap **Handheld walk mode**, hold the phone, walk slowly forward, and watch overlays. Motors stay locked off in that mode.

On the car, turn handheld off, connect BLE, then enable **Allow autonomous drive**.

## Physical mount assumptions

- Phone in **landscape**, camera forward
- Pitch ≈ **+28°** (looking upward) — configurable
- Camera near the ground, with **lateral offset** from robot center
- If geometric floor fraction is too small, autonomy is blocked and the UI shows:

  > Not enough floor in view — tilt the camera down

## OpenCV load

- Same-origin `vendor/opencv.js` + `vendor/opencv_js.wasm`
- WASM is compiled in a Web Worker; status lines should update every ~0.5s
- If the seconds counter freezes, the tab is stuck — close it and retry (or use floor-color)

## BLE

Same protocol as the rest of the repo (`Yaron-BLE`, `F`/`B`/`L`/`R`/`S`).

## Recommended test procedure

1. Open in landscape.
2. **Calibration** — rotation so physical left = image left; adjust pitch; save.
3. **Validate calibration** checklist.
4. **Start camera** → **Load OpenCV** → **Init floor** while moving slowly on clear floor.
5. Inspect debug colors (green floor / red obstacle / yellow uncertain) with motors off.
6. Only then enable autonomous drive.
7. Use **Run benchmark** on-device and export JSON.
