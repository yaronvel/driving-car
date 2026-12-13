# Apartment Nav

Car navigation for the driving-car project: **OpenCV optical flow** obstacle sensing (with luminance fallback), compass-guided short turns, and creep-forward with drift hold.

**Live:** https://yaronvel.github.io/driving-car/apps/apartment-nav/

## How to drive

1. **Connect car** (Web Bluetooth `Yaron-BLE` — Android Chrome or Bluefy on iPhone)
2. **Start camera** (rear camera preferred)
3. **Enable compass**
4. **Start nav loop** — first start boots OpenCV in a Web Worker (may take a few seconds once)
5. Use **Emergency stop** anytime

Dry run checkbox: run the full loop without sending motor commands.

## Vision

- **Primary:** OpenCV sparse optical flow + plane/parallax sectors (same worker stack as obstacle-flow)
- **Fallback:** luminance/edge free-space heuristic if OpenCV fails to load

Commands are only `F` / `L` / `R` / `S` (never reverse).

## Turns & forward

- Turns: compass short pulses aiming **12–30°**
- Forward: short creep pulses; after a turn, hold course and nudge drift

## OpenCV assets

Same-origin vendor files:

- `vendor/opencv.js`
- `vendor/opencv_js.wasm`

Worker entry: `js/vision/opencvVisionWorker.js`

## Related

- `apps/obstacle-flow/` — handheld/debug bench for the same OpenCV pipeline
