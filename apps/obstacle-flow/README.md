# Obstacle Flow — זיהוי מכשולים בזרימה אופטית

Hebrew, landscape-first debug app for the driving-car project.

**Live:** https://yaronvel.github.io/driving-car/apps/obstacle-flow/

## What it does

Two algorithms (selectable):

1. **צבע רצפה (קיים)** — port of the apartment-nav luminance/edge free-space heuristic.
2. **זרימה אופטית (חדש)** — OpenCV.js pipeline:
   - Shi-Tomasi (`goodFeaturesToTrack`) on a spatial grid
   - Sparse Lucas–Kanade (`calcOpticalFlowPyrLK`)
   - Floor-priority RANSAC homography (`findHomography`)
   - Plane + parallax residuals → floor / obstacle / uncertain
   - Optional TTC from local expansion when translating
   - 10 navigation sectors: `CLEAR` | `BLOCKED` | `UNKNOWN`

**Handheld walk-debug** is the default: no BLE/car required. Tap **מצב הליכה ידנית**, hold the phone, walk slowly forward, and watch overlays. Motors stay locked off in that mode.

On the car, turn handheld off, connect BLE, then enable **אפשר נהיגה אוטונומית**.

## Physical mount assumptions

- iPhone X in **landscape**, selfie camera forward
- Pitch ≈ **+28°** (looking upward) — configurable
- Camera near the ground, with **lateral offset** from robot center
- Floor may occupy only a small bottom band (or none). If geometric floor fraction is too small, autonomy is blocked and the UI shows:

  > אין מספיק רצפה בתמונה - יש להטות את המצלמה כלפי מטה

## Mathematical assumptions

- Floor points in consecutive frames are related by a **planar homography** under camera translation (approx.).
- Features with large residual vs that homography are treated as **off-plane** (obstacles), after MAD-based thresholding and short temporal consistency.
- **TTC ≈ s / (ds/dt)** for expanding obstacle clusters — only when mean flow indicates translation and expansion is positive.
- Pure rotation / stationary scenes do **not** yield reliable parallax depth; the navigator enters `WAIT_FOR_RELIABLE_VISION` and does not treat empty tracks as free space.

## Known limitations

- No neural nets, LiDAR, or stereo depth — same-color obstacles are found only via motion parallax.
- Upward selfie mount often shows little floor; calibrate pitch / tilt the mount down.
- iPhone X + Bluefy may need adaptive downgrades (80/50 features, 240×180).
- OpenCV.js (~10MB) is hosted same-origin at `vendor/opencv.js`. Web pages **cannot** ship pre-compiled WASM machine code; the browser must compile once. We use a **stable same-origin URL** (not blob URLs) so WebKit can keep its internal compile cache across visits. First tap of **טען OpenCV** may freeze 10–40s; later visits should be much faster unless Bluefy site data is cleared.
- This README does **not** claim physical validation on a specific iPhone run.

## BLE

Same protocol as the rest of the repo (`Yaron-BLE`, `F`/`B`/`L`/`R`/`S`, write-with-response first). Firmware lease (~550 ms) still applies; the loop refreshes commands while driving.

## Recommended test procedure

1. Open in **Bluefy**, landscape.
2. **כיול מצלמה** — set rotation so physical left = image left; adjust pitch until horizon/floor band look right; save.
3. Run **אשור כיול** checklist; optionally mark distances on the floor vs overlays.
4. **הפעל מצלמה** → wait for OpenCV → **אתחול רצפה** while rolling slowly on clear floor.
5. Inspect debug colors (green floor / red obstacle / yellow uncertain) **without** motors.
6. Only then enable **אפשר נהיגה אוטונומית**.
7. Use **בנצ׳מרק** on-device and export JSON.

## Configurable parameters

Processing size, max features, LK window/levels/iters, sector count, FB check, mount extrinsics (height, pitch, roll, FOV, offset, robot width), rotation, mirror — all in the UI / `localStorage`.
