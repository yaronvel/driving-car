# Driving Car — Follow Me (Step 1)

Phone-driven controller for an ESP32 **M5Stack Core** toy car. The phone mounts on the car, runs this page, sees you with its camera, and steers over **Bluetooth LE**. Spoken debug uses the phone’s **text-to-speech**.

Live page (after GitHub Pages is on): **https://yaronvel.github.io/driving-car/**

Apartment navigation app (Phase 1): **https://yaronvel.github.io/driving-car/apps/apartment-nav/**

Straight drive (compass hold): **https://yaronvel.github.io/driving-car/apps/straight-drive/**

Obstacle flow (OpenCV plane+parallax debug): **https://yaronvel.github.io/driving-car/apps/obstacle-flow/**

Wall flow (two photos → motion plot + text): **https://yaronvel.github.io/driving-car/apps/wall-flow/**

## Apartment Nav app (Phase 1)

A separate app lives in `apps/apartment-nav/` so experiments for whole-apartment traversal do not disturb the follow-me app.

Phase 1 includes:

- BLE connect/disconnect to the same firmware service/characteristic
- camera preview loop with adjustable interval
- TTS debug channel
- emergency stop and auto stop on BLE disconnect
- camera-based free-space + wall-cue heuristic navigation
- command policy limited to `F`, `L`, `R`, `S` (no logical reverse)
- direction invert checkbox for motor polarity (`B` can represent physical forward)
- spoken explanation for each navigation decision + payload

This is the base for next-phase mapping and apartment-scale coverage.

## What this step does

1. Connect to the car (`Yaron-BLE`).
2. Open the rear/environment camera.
3. Track body pose (MoveNet) — **any** visible body part (face, torso, or a single leg joint) is enough. Auto-scans rotation + horizontal/vertical flips when the target is lost.
4. Drive carefully:
   - centered → forward
   - off-center → forward with a mild arc turn
   - too close / too far / lost → stop
5. Speak status changes (“following straight”, “turning left”, “too close…”.).

Motor writes match the firmware lease (~550 ms): the page refreshes commands about every 200 ms while following.

## Requirements

| Piece | Notes |
| --- | --- |
| Firmware | `firmware/car_ble_v2.ino` on the M5Stack Core |
| Phone browser | **Chrome on Android** (Web Bluetooth). iOS Safari does not support Web Bluetooth. |
| Hosting | HTTPS (GitHub Pages) so camera + Bluetooth APIs work |
| Power / space | Clear floor; expect mechanical tuning — start with **Send motor commands** unchecked if you only want vision+TTS |

## BLE protocol (firmware)

- Device name: `Yaron-BLE`
- Service: `c45a1000-65cc-46ed-a550-a30373a92e46`
- Characteristic (write): `c45a1001-65cc-46ed-a550-a30373a92e46`
- Payloads: `F`, `F:<turn>`, `B`, `B:<turn>`, `L`, `R`, `S`
- `turn` is −100…100 (negative = left). No write for ~550 ms → auto stop.

## How to run a test

1. Flash / power the car; confirm it advertises as `Yaron-BLE`.
2. On the phone, open the GitHub Pages URL in Chrome.
3. **Connect car** → pick `Yaron-BLE`.
4. **Start camera** → allow camera; wait until “vision ready”.
5. With the phone still mounted, use **Phone mount orientation** / **Rotate +90°** until your body/legs look upright in the preview (orange dots on hips/knees/ankles). Try **180°** if the phone is upside down.
6. Optional: uncheck **Send motor commands**, walk in front of the camera, confirm box + TTS.
7. If left/right steering feels inverted, enable **Mirror image**.
8. Check **Send motor commands**, stand a few meters ahead, **Start follow**.
9. Keep **Max turn** low (default 35) while the chassis is shaky.
10. **Stop** (or hide the tab) to cut motors.

## Careful-mode knobs

- **Phone mount orientation** — rotate the camera frame before detection (0/90/180/270). Needed when the phone is tilted or upside-down on the car.
- **Mirror image** — flip left/right if steering goes the wrong way.
- **Max turn** — caps arc steering (keep low at first).
- **Center dead-zone** — ignore small left/right error.
- **Too-close height** — stop when the person box is tall in the frame.
- **Min person height** — ignore tiny / distant detections.

## Project layout

```
index.html          UI
css/style.css
js/app.js           wiring
js/ble.js           Web Bluetooth
js/vision.js        camera + person detect
js/control.js       follow policy
js/tts.js           speech debug
firmware/car_ble_v2.ino
```

## Next steps (later)

- Smoother steering / hysteresis when the car wobbles
- Better distance estimate (pose / depth) instead of box height alone
- Obstacle awareness
- Optional local `python -m http.server` only helps on desktop; phones still need HTTPS for a real run

## Local preview (desktop)

```bash
cd driving-car
python3 -m http.server 8080
```

Open `http://localhost:8080` — Bluetooth still needs a supported browser; camera works on localhost.
