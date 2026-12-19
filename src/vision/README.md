# AirDeck Vision & Anti-False-Trigger Engine (`src/vision`)

On-device webcam hand-tracking, 21-landmark One-Euro filtering, and deterministic gesture state machine implementing all frozen thresholds in `docs/STATE_MACHINE.md`.

## Local On-Device Assets (No Runtime CDN)

`createVisionPipeline` never loads Wasm or model binaries from a remote CDN at runtime (and rejects non-localhost `http(s)://` URLs). Place the required local assets under `public/` so Vite/Tauri bundle them into the app:

1. **Hand Landmarker model (`hand_landmarker.task`)**
   - Default path: `public/models/hand_landmarker.task` (served at `/models/hand_landmarker.task`)
   - Obtain the official MediaPipe `hand_landmarker.task` (float16) model ahead of time and place it at `public/models/hand_landmarker.task`.

2. **MediaPipe Vision Wasm runtime**
   - Default path: `public/mediapipe/wasm/` (served at `/mediapipe/wasm`)
   - Copy directly from the installed npm package:
     ```bash
     mkdir -p public/mediapipe/wasm
     cp node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.* public/mediapipe/wasm/
     cp node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_module_internal.* public/mediapipe/wasm/
     ```

Both paths are configurable via `createVisionPipeline({ wasmPath, modelAssetPath })`.

> **MediaPipe Web SDK note**: In `@mediapipe/tasks-vision` (Wasm/Web), `HandLandmarker` exposes `runningMode: "IMAGE" | "VIDEO"` (unlike Android/iOS which name live mode `"LIVE_STREAM"`). `VisionPipeline` configures `runningMode: "VIDEO"` and feeds live 640×480 webcam frames via `detectForVideo(video, timestampMs)` throttled to ≥ 33ms (~24–30 FPS).

## Module Overview

- `oneEuro.ts` — `OneEuroFilter` (1D) and `LandmarkOneEuroFilter` (21 landmarks × x/y/z; `minCutoff=1.2 Hz`, `beta=0.02`, `dCutoff=1.0 Hz`; auto-reset on hand loss > 300ms).
- `poseClassifier.ts` — Pure single-frame geometric classifier (`OPEN_PALM`, `FIST`, `PEACE`, `PINCH` with 0.28/0.40 hysteresis, `SHUSH` mouth-zone check).
- `stateMachine.ts` — Pure, side-effect-free `GestureStateMachine` (`createGestureEngine(config)`) with explicit `process(landmarks | null, nowMs)` and zero DOM/time globals. Also exports `createVolumeDispatchThrottle` (20Hz, Δ ≥ 0.01).
- `eventBus.ts` — Tiny typed event bus emitting `gesture` (`GestureEvent`), `continuous` (`ContinuousChannelUpdate`), `frame`, `pause`, and `error`.
- `pipeline.ts` — `createVisionPipeline` (640×480 `getUserMedia`, horizontal x-mirroring, `HandLandmarker`, `LandmarkOneEuroFilter`, `GestureStateMachine`, `start()` / `stop()` / `pause()` / `resume()`, plus `bindPauseHook`). Both `stop()` and `pause()` stop every `MediaStreamTrack` so the webcam LED turns off immediately.
- `useVisionPause.ts` — React hook (`useVisionPause(pipeline)`) for pause/resume UI integration.
- `index.ts` — Barrel export of the complete public API.

## Quick Usage

### Pure Unit Testing (Synthetic Frames)
```ts
import { createGestureEngine } from "./vision";

const engine = createGestureEngine({ initialVolume: 0.5 });
const result = engine.process(mirroredLandmarks21, 1033);
// result.gestures: GestureEvent[]
// result.continuous: ContinuousChannelUpdate[]
```

### Live Webcam Pipeline
```ts
import { createVisionPipeline, bindPauseHook } from "./vision";

const pipeline = createVisionPipeline({
  wasmPath: "/mediapipe/wasm",
  modelAssetPath: "/models/hand_landmarker.task",
});

pipeline.events.on("gesture", (ev) => { /* dispatch action / update HUD */ });
pipeline.events.on("continuous", (update) => { /* volume / scroll */ });

await pipeline.start();
// Pause (turns off webcam LED, halts events):
pipeline.pause();
// Resume:
await pipeline.resume();
// Full shutdown (stops tracks + closes HandLandmarker):
pipeline.stop();
```
