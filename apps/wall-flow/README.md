# Wall Flow

Browser port of `wall_flow_v3.py`: take two photos on a phone, get the `--plot` arrow image and the same text summary.

**Live:** https://yaronvel.github.io/driving-car/apps/wall-flow/

## Use

1. Open the page on your phone.
2. Capture **Photo A**, then **Photo B** (same orientation / similar framing).
3. Tap **Run wall_flow**.
4. See the flow plot and the printed analysis below.

OpenCV.js runs in a Web Worker (`vendor/opencv.js` + `opencv_js.wasm`).

## Local

Serve the repo root over HTTPS or localhost (Workers + WASM need a proper origin):

```bash
npx --yes serve -l 8080 .
# then open http://localhost:8080/apps/wall-flow/
```
