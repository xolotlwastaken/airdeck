import { describe, expect, it, vi } from "vitest";
import type { ContinuousChannelUpdate, GestureEvent } from "../contracts/gestures";
import { createVisionEventBus } from "./eventBus";
import {
  bindPauseHook,
  createVisionPipeline,
  DEFAULT_VISION_PIPELINE_CONFIG,
  type HandLandmarkerLike,
  type MediaStreamLike,
  type VideoElementLike,
} from "./pipeline";
import { makeOpenPalm, translateLandmarks } from "./testHelpers";

describe("VisionEventBus", () => {
  it("delivers typed GestureEvent and ContinuousChannelUpdate payloads and unsubscribes cleanly", () => {
    const bus = createVisionEventBus();
    const gestures: GestureEvent[] = [];
    const continuous: ContinuousChannelUpdate[] = [];

    const offGesture = bus.on("gesture", (e) => gestures.push(e));
    const offCont = bus.on("continuous", (e) => continuous.push(e));

    const sampleGesture: GestureEvent = {
      type: "OPEN_PALM",
      state: "TRIGGERED",
      progress: 1,
      anchor: { x: 0.5, y: 0.5, z: 0 },
      timestamp: 1000,
      action: "PLAY_PAUSE",
    };
    const sampleCont: ContinuousChannelUpdate = {
      channel: "volume",
      value: 0.75,
      active: true,
      timestamp: 1033,
    };

    bus.emit("gesture", sampleGesture);
    bus.emit("continuous", sampleCont);

    expect(gestures).toEqual([sampleGesture]);
    expect(continuous).toEqual([sampleCont]);

    offGesture();
    offCont();

    bus.emit("gesture", sampleGesture);
    bus.emit("continuous", sampleCont);
    expect(gestures).toHaveLength(1);
    expect(continuous).toHaveLength(1);
  });

  it("supports once() listeners", () => {
    const bus = createVisionEventBus();
    const calls: boolean[] = [];
    bus.once("pause", ({ paused }) => calls.push(paused));
    bus.emit("pause", { paused: true });
    bus.emit("pause", { paused: false });
    expect(calls).toEqual([true]);
  });
});

function createPipelineHarness() {
  let nowMs = 1000;
  let rafIdCounter = 0;
  const rafQueue = new Map<number, (ts: number) => void>();

  const createdStreams: Array<{ tracks: Array<{ stop: ReturnType<typeof vi.fn>; readyState: string }> }> = [];
  const getUserMedia = vi.fn(async (_constraints: MediaStreamConstraints): Promise<MediaStreamLike> => {
    const track = {
      readyState: "live",
      stop: vi.fn(function (this: { readyState: string }) {
        this.readyState = "ended";
      }),
    };
    const streamObj = { tracks: [track] };
    createdStreams.push(streamObj);
    return {
      getTracks: () => streamObj.tracks,
    };
  });

  const video: VideoElementLike = {
    srcObject: null,
    readyState: 4, // HAVE_ENOUGH_DATA
    videoWidth: 640,
    videoHeight: 480,
    muted: false,
    playsInline: false,
    play: vi.fn(async () => undefined),
    pause: vi.fn(),
  };

  let nextResult: ReturnType<HandLandmarkerLike["detectForVideo"]> = {
    landmarks: [],
    handedness: [],
  };

  const landmarker: HandLandmarkerLike = {
    detectForVideo: vi.fn(() => nextResult),
    close: vi.fn(),
  };

  const createLandmarker = vi.fn(async () => landmarker);

  const pipeline = createVisionPipeline(
    {
      wasmPath: "/mediapipe/wasm",
      modelAssetPath: "/models/hand_landmarker.task",
    },
    {
      getUserMedia,
      createLandmarker,
      createVideoElement: () => video,
      requestAnimationFrame: (cb) => {
        const id = ++rafIdCounter;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id) => {
        rafQueue.delete(id);
      },
      now: () => nowMs,
    },
  );

  function tick(advanceMs: number): void {
    nowMs += advanceMs;
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(nowMs);
    }
  }

  return {
    pipeline,
    getUserMedia,
    createLandmarker,
    landmarker,
    video,
    createdStreams,
    setResult: (res: ReturnType<HandLandmarkerLike["detectForVideo"]>) => {
      nextResult = res;
    },
    tick,
    getPendingRafCount: () => rafQueue.size,
  };
}

describe("VisionPipeline", () => {
  it("uses local public asset defaults (no CDN) and 640x480 @ 33ms throttle", () => {
    expect(DEFAULT_VISION_PIPELINE_CONFIG.width).toBe(640);
    expect(DEFAULT_VISION_PIPELINE_CONFIG.height).toBe(480);
    expect(DEFAULT_VISION_PIPELINE_CONFIG.minFrameIntervalMs).toBe(33);
    expect(DEFAULT_VISION_PIPELINE_CONFIG.wasmPath).toBe("/mediapipe/wasm");
    expect(DEFAULT_VISION_PIPELINE_CONFIG.modelAssetPath).toBe("/models/hand_landmarker.task");
  });

  it("requests 640x480 webcam stream, throttles inference to >= 33ms, mirrors x, and emits GestureEvent", async () => {
    const h = createPipelineHarness();
    const gestures: GestureEvent[] = [];
    h.pipeline.events.on("gesture", (e) => gestures.push(e));

    await h.pipeline.start();

    expect(h.getUserMedia).toHaveBeenCalledWith({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: "user",
      },
      audio: false,
    });
    expect(h.createLandmarker).toHaveBeenCalledWith(
      expect.objectContaining({
        wasmPath: "/mediapipe/wasm",
        modelAssetPath: "/models/hand_landmarker.task",
        numHands: 1,
        minConfidence: 0.5,
      }),
    );

    // Raw camera palm with wrist at x = 0.25 -> after horizontal mirror, x = 0.75
    const rawPalm = makeOpenPalm({ wristX: 0.25, wristY: 0.65 });
    h.setResult({
      landmarks: [rawPalm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });

    // Frame 1 at t=1033 (runs)
    h.tick(33);
    expect(h.landmarker.detectForVideo).toHaveBeenCalledTimes(1);

    // Frame skipped because dt = 16ms < 33ms
    h.tick(16);
    expect(h.landmarker.detectForVideo).toHaveBeenCalledTimes(1);

    // Frame 2 at +20ms (total 36ms >= 33ms -> runs)
    h.tick(20);
    expect(h.landmarker.detectForVideo).toHaveBeenCalledTimes(2);

    // Frame 3 (+33ms -> 3rd stable frame -> DWELLING starts!)
    h.tick(33);
    expect(gestures).toHaveLength(1);
    expect(gestures[0].type).toBe("OPEN_PALM");
    expect(gestures[0].state).toBe("DWELLING");
    // Mirrored x: raw middle MCP x was 0.25 -> mirrored anchor x should be 0.75
    expect(gestures[0].anchor.x).toBeCloseTo(0.75, 2);

    // Advance 350ms in ~35ms steps to trigger OPEN_PALM
    for (let i = 0; i < 11; i++) {
      h.tick(35);
    }
    expect(gestures.some((g) => g.type === "OPEN_PALM" && g.state === "TRIGGERED")).toBe(true);
  });

  it("ignores low-confidence detections (< 0.6)", async () => {
    const h = createPipelineHarness();
    const gestures: GestureEvent[] = [];
    h.pipeline.events.on("gesture", (e) => gestures.push(e));

    await h.pipeline.start();
    const rawPalm = makeOpenPalm();
    h.setResult({
      landmarks: [rawPalm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.45 }]],
    });

    for (let i = 0; i < 10; i++) {
      h.tick(35);
    }
    expect(gestures).toHaveLength(0);
  });

  it("stop() stops all MediaStream tracks (webcam LED off), cancels rAF, and closes HandLandmarker", async () => {
    const h = createPipelineHarness();
    await h.pipeline.start();
    expect(h.createdStreams).toHaveLength(1);
    expect(h.getPendingRafCount()).toBe(1);

    h.pipeline.stop();

    expect(h.createdStreams[0].tracks[0].stop).toHaveBeenCalledTimes(1);
    expect(h.createdStreams[0].tracks[0].readyState).toBe("ended");
    expect(h.video.srcObject).toBeNull();
    expect(h.landmarker.close).toHaveBeenCalledTimes(1);
    expect(h.getPendingRafCount()).toBe(0);
    expect(h.pipeline.isRunning()).toBe(false);
  });

  it("pause() stops camera tracks and halts events; resume() restarts webcam and tracking", async () => {
    const h = createPipelineHarness();
    const gestures: GestureEvent[] = [];
    const pauseEvents: boolean[] = [];
    h.pipeline.events.on("gesture", (e) => gestures.push(e));
    h.pipeline.events.on("pause", ({ paused }) => pauseEvents.push(paused));

    await h.pipeline.start();
    const rawPalm = makeOpenPalm();
    h.setResult({
      landmarks: [rawPalm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });

    h.pipeline.pause();
    expect(h.pipeline.isPaused()).toBe(true);
    expect(pauseEvents).toEqual([true]);
    // Webcam tracks MUST be stopped on pause (STATE_MACHINE.md rule 5)
    expect(h.createdStreams[0].tracks[0].stop).toHaveBeenCalledTimes(1);
    expect(h.video.srcObject).toBeNull();
    expect(h.getPendingRafCount()).toBe(0);

    // Ticking while paused emits nothing
    h.tick(100);
    expect(gestures).toHaveLength(0);

    // Resume re-acquires webcam and emits events again
    await h.pipeline.resume();
    expect(h.pipeline.isPaused()).toBe(false);
    expect(pauseEvents).toEqual([true, false]);
    expect(h.createdStreams).toHaveLength(2);
    expect(h.getPendingRafCount()).toBe(1);

    h.tick(35);
    h.tick(35);
    h.tick(35);
    expect(gestures.some((g) => g.state === "DWELLING")).toBe(true);
  });

  it("mirrors swipe direction correctly: raw camera -x (right hand moving right) becomes SWIPE_RIGHT", async () => {
    const h = createPipelineHarness();
    const gestures: GestureEvent[] = [];
    h.pipeline.events.on("gesture", (e) => gestures.push(e));

    await h.pipeline.start();
    // Raw camera x moves from 0.85 down to 0.15 (-x in raw camera => +x mirrored => SWIPE_RIGHT)
    const base = makeOpenPalm({ wristX: 0.85, wristY: 0.55 });
    for (let i = 0; i < 10; i++) {
      const shifted = translateLandmarks(base, -i * 0.08, 0);
      h.setResult({
        landmarks: [shifted.map((p) => ({ ...p }))],
        handedness: [[{ score: 0.95 }]],
      });
      h.tick(33);
    }

    expect(gestures.some((g) => g.type === "SWIPE_RIGHT" && g.state === "TRIGGERED")).toBe(true);
  });

  it("bindPauseHook wires external kill-switch subscription to pause()/resume()", async () => {
    const h = createPipelineHarness();
    await h.pipeline.start();

    let emitKillSwitch: ((paused: boolean) => void) | null = null;
    const unsubSpy = vi.fn();
    const detach = bindPauseHook(h.pipeline, (cb) => {
      emitKillSwitch = cb;
      return unsubSpy;
    });

    emitKillSwitch!(true);
    expect(h.pipeline.isPaused()).toBe(true);

    emitKillSwitch!(false);
    await Promise.resolve();
    expect(h.pipeline.isPaused()).toBe(false);

    detach();
    expect(unsubSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects remote CDN asset URLs when using default local landmarker loader", async () => {
    const pipeline = createVisionPipeline({
      wasmPath: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm",
      modelAssetPath: "/models/hand_landmarker.task",
    });

    await expect(pipeline.start()).rejects.toThrow(/remote host/i);
    expect(pipeline.isRunning()).toBe(false);
  });
});
