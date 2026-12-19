import { describe, expect, it, vi } from "vitest";
import type {
  ContinuousChannelUpdate,
  GestureEvent,
  PointerUpdate,
} from "../contracts/gestures";
import { createVisionEventBus } from "./eventBus";
import {
  createVisionPipeline,
  type HandLandmarkerLike,
  type MediaStreamLike,
  type VideoElementLike,
} from "./pipeline";
import type { PointerCommand } from "./pointer";
import { makeOpenPalm, makePeace, makePinch, translateLandmarks } from "./testHelpers";

function createPointerPipelineHarness(options?: {
  withVfc?: boolean;
  withApplyConstraints?: boolean;
  failConstrainedGetUserMedia?: boolean;
  failApplyConstraints?: boolean;
}) {
  let nowMs = 1000;
  let rafIdCounter = 0;
  let vfcIdCounter = 0;
  const rafQueue = new Map<number, (ts: number) => void>();
  const vfcQueue = new Map<number, (now: number, meta: { mediaTime?: number }) => void>();

  const createdTracks: Array<{
    stop: ReturnType<typeof vi.fn<() => void>>;
    applyConstraints?: ReturnType<typeof vi.fn<(constraints: MediaTrackConstraints) => Promise<void>>>;
  }> = [];

  const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints): Promise<MediaStreamLike> => {
    const videoConstraints = constraints.video as MediaTrackConstraints | undefined;
    if (options?.failConstrainedGetUserMedia && videoConstraints?.frameRate) {
      throw new Error("OverconstrainedError");
    }
    const track: {
      stop: ReturnType<typeof vi.fn<() => void>>;
      applyConstraints?: ReturnType<typeof vi.fn<(constraints: MediaTrackConstraints) => Promise<void>>>;
    } = {
      stop: vi.fn<() => void>(),
    };
    if (options?.withApplyConstraints) {
      track.applyConstraints = vi.fn<(constraints: MediaTrackConstraints) => Promise<void>>(
        async () => {
          if (options?.failApplyConstraints) {
            throw new Error("OverconstrainedError");
          }
        },
      );
    }
    createdTracks.push(track);
    return {
      getTracks: () => [track],
    };
  });

  const video: VideoElementLike = {
    srcObject: null,
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    muted: false,
    playsInline: false,
    play: vi.fn(async () => undefined),
    pause: vi.fn(),
    ...(options?.withVfc
      ? {
          requestVideoFrameCallback: vi.fn((cb) => {
            const id = ++vfcIdCounter;
            vfcQueue.set(id, cb);
            return id;
          }),
          cancelVideoFrameCallback: vi.fn((id: number) => {
            vfcQueue.delete(id);
          }),
        }
      : {}),
  };

  let nextResult: ReturnType<HandLandmarkerLike["detectForVideo"]> = {
    landmarks: [],
    handedness: [],
  };

  const createdLandmarkers: Array<{
    detectForVideo: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }> = [];

  const createLandmarker = vi.fn(async () => {
    const lm = {
      detectForVideo: vi.fn(() => nextResult),
      close: vi.fn(),
    };
    createdLandmarkers.push(lm);
    return lm;
  });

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
    const rafEntries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of rafEntries) {
      cb(nowMs);
    }
    const vfcEntries = Array.from(vfcQueue.entries());
    vfcQueue.clear();
    for (const [, cb] of vfcEntries) {
      cb(nowMs, { mediaTime: nowMs / 1000 });
    }
  }

  return {
    pipeline,
    getUserMedia,
    createLandmarker,
    createdLandmarkers,
    createdTracks,
    video,
    setResult: (res: ReturnType<HandLandmarkerLike["detectForVideo"]>) => {
      nextResult = res;
    },
    tick,
    getPendingRafCount: () => rafQueue.size,
    getPendingVfcCount: () => vfcQueue.size,
  };
}

describe("VisionEventBus pointer events", () => {
  it("delivers pointer and pointerCommand payloads and unsubscribes cleanly", () => {
    const bus = createVisionEventBus();
    const updates: PointerUpdate[] = [];
    const commands: PointerCommand[] = [];

    const offPointer = bus.on("pointer", (u) => updates.push(u));
    const offCmd = bus.on("pointerCommand", (c) => commands.push(c));

    const sampleUpdate: PointerUpdate = {
      x: 0.4,
      y: 0.6,
      phase: "hover",
      pinch: 0.2,
      active: true,
      timestamp: 1000,
    };
    const sampleMove: PointerCommand = { type: "move", x: 0.4, y: 0.6 };
    const sampleButton: PointerCommand = { type: "button", button: "left", action: "down" };

    bus.emit("pointer", sampleUpdate);
    bus.emit("pointerCommand", sampleMove);
    bus.emit("pointerCommand", sampleButton);

    expect(updates).toEqual([sampleUpdate]);
    expect(commands).toEqual([sampleMove, sampleButton]);

    offPointer();
    offCmd();

    bus.emit("pointer", sampleUpdate);
    bus.emit("pointerCommand", sampleMove);
    expect(updates).toHaveLength(1);
    expect(commands).toHaveLength(2);
  });
});

describe("VisionPipeline pointer mode", () => {
  it("routes frames to pointer engine when ON and emits pointer + pointerCommand events", async () => {
    const h = createPointerPipelineHarness();
    const updates: PointerUpdate[] = [];
    const commands: PointerCommand[] = [];

    h.pipeline.events.on("pointer", (u) => updates.push(u));
    h.pipeline.events.on("pointerCommand", (c) => commands.push(c));

    await h.pipeline.start();
    h.pipeline.setPointerMode(true);
    expect(h.pipeline.isPointerMode()).toBe(true);

    const palm1 = makeOpenPalm({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [palm1.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    h.tick(35);

    const palm2 = translateLandmarks(palm1, -0.05, -0.05);
    h.setResult({
      landmarks: [palm2.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    h.tick(35);

    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(updates[0].active).toBe(true);
    expect(updates[0].phase).toBe("hover");
    expect(commands.some((c) => c.type === "move")).toBe(true);
  });

  it("disables discrete gestures and PINCH_VOLUME while pointer mode is ON, but keeps PEACE_SCROLL", async () => {
    const h = createPointerPipelineHarness();
    const gestures: GestureEvent[] = [];
    const continuous: ContinuousChannelUpdate[] = [];

    h.pipeline.events.on("gesture", (g) => gestures.push(g));
    h.pipeline.events.on("continuous", (c) => continuous.push(c));

    await h.pipeline.start();
    h.pipeline.setPointerMode(true);

    // Hold OPEN_PALM well past 350ms dwell: should NOT trigger OPEN_PALM
    const palm = makeOpenPalm({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [palm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    for (let i = 0; i < 15; i++) {
      h.tick(35);
    }
    expect(gestures.some((g) => g.type === "OPEN_PALM")).toBe(false);

    // Hold PINCH well past 400ms dwell: should NOT trigger PINCH_VOLUME
    const pinch = makePinch({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [pinch.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    for (let i = 0; i < 16; i++) {
      h.tick(35);
    }
    expect(gestures.some((g) => g.type === "PINCH_VOLUME")).toBe(false);

    // PEACE_SCROLL should still work in pointer mode
    const peace = makePeace({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [peace.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    for (let i = 0; i < 12; i++) {
      h.tick(35);
    }
    const peaceMoved = translateLandmarks(peace, 0, -0.1);
    h.setResult({
      landmarks: [peaceMoved.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    for (let i = 0; i < 3; i++) {
      h.tick(35);
    }

    expect(gestures.some((g) => g.type === "PEACE_SCROLL")).toBe(true);
    expect(continuous.some((c) => c.channel === "scroll" && c.active)).toBe(true);
  });

  it("emits a final button up command when turning pointer mode OFF while button is down, and restores gestures", async () => {
    const h = createPointerPipelineHarness();
    const commands: PointerCommand[] = [];
    const gestures: GestureEvent[] = [];

    h.pipeline.events.on("pointerCommand", (c) => commands.push(c));
    h.pipeline.events.on("gesture", (g) => gestures.push(g));

    await h.pipeline.start();
    h.pipeline.setPointerMode(true);

    // Start with open hand then pinch to trigger button down
    const palm = makeOpenPalm({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [palm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    h.tick(35);

    const pinch = makePinch({ wristX: 0.5, wristY: 0.65, pinchRatio: 0.15 });
    h.setResult({
      landmarks: [pinch.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    h.tick(35);

    expect(commands.some((c) => c.type === "button" && c.action === "down")).toBe(true);

    const countBeforeOff = commands.length;
    h.pipeline.setPointerMode(false);
    expect(h.pipeline.isPointerMode()).toBe(false);

    const afterOff = commands.slice(countBeforeOff);
    expect(afterOff).toContainEqual({ type: "button", button: "left", action: "up" });

    // Turning OFF again when already OFF should NOT emit another up
    const countAfterFirstOff = commands.length;
    h.pipeline.setPointerMode(false);
    expect(commands.length).toBe(countAfterFirstOff);

    // Gesture mode is restored: OPEN_PALM can trigger again
    h.setResult({
      landmarks: [palm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    for (let i = 0; i < 15; i++) {
      h.tick(35);
    }
    expect(gestures.some((g) => g.type === "OPEN_PALM" && g.state === "TRIGGERED")).toBe(true);
  });

  it("does not emit button up when turning pointer mode OFF if no button was down", async () => {
    const h = createPointerPipelineHarness();
    const commands: PointerCommand[] = [];
    h.pipeline.events.on("pointerCommand", (c) => commands.push(c));

    await h.pipeline.start();
    h.pipeline.setPointerMode(true);

    const palm = makeOpenPalm({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [palm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    h.tick(35);

    h.pipeline.setPointerMode(false);
    expect(commands.some((c) => c.type === "button" && c.action === "up")).toBe(false);
  });

  it("preserves user settings across pointer mode ON/OFF even if setSettings is called while ON", async () => {
    const h = createPointerPipelineHarness();
    const gestures: GestureEvent[] = [];
    h.pipeline.events.on("gesture", (g) => gestures.push(g));

    await h.pipeline.start();
    h.pipeline.setPointerMode(true);

    // User updates settings while pointer mode is ON (e.g. disables OPEN_PALM, enables MIC_MUTE)
    h.pipeline.setSettings({
      enabled: {
        OPEN_PALM: false,
        SWIPE_LEFT: true,
        SWIPE_RIGHT: true,
        PINCH_VOLUME: true,
        MIC_MUTE: true,
        PEACE_SCROLL: true,
      },
      dwellScale: 1.0,
      debugHud: false,
    });

    // While pointer mode is still ON, PINCH_VOLUME must remain disabled
    const pinch = makePinch({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [pinch.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    for (let i = 0; i < 16; i++) {
      h.tick(35);
    }
    expect(gestures.some((g) => g.type === "PINCH_VOLUME")).toBe(false);

    // Turn pointer mode OFF -> PINCH_VOLUME should now be enabled, OPEN_PALM should stay disabled
    h.pipeline.setPointerMode(false);

    const palm = makeOpenPalm({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [palm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    for (let i = 0; i < 15; i++) {
      h.tick(35);
    }
    expect(gestures.some((g) => g.type === "OPEN_PALM")).toBe(false);

    h.setResult({
      landmarks: [pinch.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    for (let i = 0; i < 16; i++) {
      h.tick(35);
    }
    expect(gestures.some((g) => g.type === "PINCH_VOLUME")).toBe(true);
  });

  it("drops the 33ms frame throttle in pointer mode (processes 16ms frames) and restores throttle when OFF", async () => {
    const h = createPointerPipelineHarness();
    const updates: PointerUpdate[] = [];
    h.pipeline.events.on("pointer", (u) => updates.push(u));

    await h.pipeline.start();
    h.pipeline.setPointerMode(true);
    await Promise.resolve();

    const palm = makeOpenPalm({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [palm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });

    const lm = h.createdLandmarkers[h.createdLandmarkers.length - 1];
    const callsBefore = lm.detectForVideo.mock.calls.length;

    // 4 frames at 16ms intervals (60fps) -> all 4 should run inference in pointer mode
    h.tick(16);
    h.tick(16);
    h.tick(16);
    h.tick(16);
    expect(lm.detectForVideo.mock.calls.length - callsBefore).toBe(4);
    expect(updates.length).toBeGreaterThanOrEqual(4);

    // Turn pointer mode OFF -> 33ms throttle is restored
    h.pipeline.setPointerMode(false);
    await Promise.resolve();
    const lmOff = h.createdLandmarkers[h.createdLandmarkers.length - 1];
    h.tick(33); // runs
    expect(lmOff.detectForVideo).toHaveBeenCalledTimes(1);
    h.tick(16); // skipped (< 33ms)
    expect(lmOff.detectForVideo).toHaveBeenCalledTimes(1);
  });

  it("uses requestVideoFrameCallback when available in pointer mode, else falls back to rAF", async () => {
    const h = createPointerPipelineHarness({ withVfc: true });
    await h.pipeline.start();
    // Gesture mode uses rAF
    expect(h.getPendingRafCount()).toBe(1);
    expect(h.getPendingVfcCount()).toBe(0);

    // Switching to pointer mode switches scheduling to requestVideoFrameCallback
    h.pipeline.setPointerMode(true);
    await Promise.resolve();
    expect(h.getPendingVfcCount()).toBe(1);
    expect(h.getPendingRafCount()).toBe(0);

    h.tick(16);
    expect(h.video.requestVideoFrameCallback).toHaveBeenCalled();

    // Switching back to gesture mode cancels vfc and resumes rAF
    h.pipeline.setPointerMode(false);
    await Promise.resolve();
    expect(h.getPendingVfcCount()).toBe(0);
    expect(h.getPendingRafCount()).toBe(1);
    expect(h.video.cancelVideoFrameCallback).toHaveBeenCalled();
  });

  it("requests 640x480 with frameRate ideal 60 min 30 when starting in pointer mode, and falls back gracefully", async () => {
    const h = createPointerPipelineHarness();
    h.pipeline.setPointerMode(true);
    await h.pipeline.start();

    expect(h.getUserMedia).toHaveBeenCalledWith({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: "user",
        frameRate: { ideal: 60, min: 30 },
      },
      audio: false,
    });

    // Fallback when hardware/browser rejects frameRate constraint
    const hFallback = createPointerPipelineHarness({ failConstrainedGetUserMedia: true });
    hFallback.pipeline.setPointerMode(true);
    await hFallback.pipeline.start();

    expect(hFallback.getUserMedia).toHaveBeenCalledTimes(2);
    expect(hFallback.getUserMedia).toHaveBeenLastCalledWith({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: "user",
      },
      audio: false,
    });
    expect(hFallback.pipeline.isRunning()).toBe(true);
  });

  it("uses track.applyConstraints when toggling pointer mode without stopping webcam tracks", async () => {
    const h = createPointerPipelineHarness({ withApplyConstraints: true });
    await h.pipeline.start();
    expect(h.createdTracks).toHaveLength(1);

    h.pipeline.setPointerMode(true);
    await Promise.resolve();

    expect(h.createdTracks[0].stop).not.toHaveBeenCalled();
    expect(h.createdTracks[0].applyConstraints).toHaveBeenCalledWith(
      expect.objectContaining({
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 60, min: 30 },
      }),
    );

    h.pipeline.setPointerMode(false);
    await Promise.resolve();
    expect(h.createdTracks[0].stop).not.toHaveBeenCalled();
    expect(h.createdTracks[0].applyConstraints).toHaveBeenLastCalledWith(
      expect.objectContaining({
        width: { ideal: 640 },
        height: { ideal: 480 },
      }),
    );

    // Graceful fallback if applyConstraints rejects
    const hFail = createPointerPipelineHarness({
      withApplyConstraints: true,
      failApplyConstraints: true,
    });
    await hFail.pipeline.start();
    expect(() => hFail.pipeline.setPointerMode(true)).not.toThrow();
    await Promise.resolve();
    expect(hFail.pipeline.isRunning()).toBe(true);
  });

  it("recreates HandLandmarker with 0.35 confidence in pointer mode and 0.5 otherwise, closing old landmarker", async () => {
    const h = createPointerPipelineHarness();
    await h.pipeline.start();

    expect(h.createLandmarker).toHaveBeenCalledTimes(1);
    expect(h.createLandmarker).toHaveBeenLastCalledWith(
      expect.objectContaining({ minConfidence: 0.5 }),
    );
    const firstLm = h.createdLandmarkers[0];

    h.pipeline.setPointerMode(true);
    await Promise.resolve();

    expect(h.createLandmarker).toHaveBeenCalledTimes(2);
    expect(h.createLandmarker).toHaveBeenLastCalledWith(
      expect.objectContaining({ minConfidence: 0.35 }),
    );
    expect(firstLm.close).toHaveBeenCalledTimes(1);
    const secondLm = h.createdLandmarkers[1];

    h.pipeline.setPointerMode(false);
    await Promise.resolve();

    expect(h.createLandmarker).toHaveBeenCalledTimes(3);
    expect(h.createLandmarker).toHaveBeenLastCalledWith(
      expect.objectContaining({ minConfidence: 0.5 }),
    );
    expect(secondLm.close).toHaveBeenCalledTimes(1);
  });

  it("accepts hand confidence >= 0.35 in pointer mode and rejects < 0.35", async () => {
    const h = createPointerPipelineHarness();
    const updates: PointerUpdate[] = [];
    h.pipeline.events.on("pointer", (u) => updates.push(u));

    h.pipeline.setPointerMode(true);
    await h.pipeline.start();

    const palm = makeOpenPalm({ wristX: 0.5, wristY: 0.65 });
    // 0.40 >= 0.35 -> accepted in pointer mode (was rejected at 0.6 in v1)
    h.setResult({
      landmarks: [palm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.4 }]],
    });
    h.tick(16);
    expect(updates).toHaveLength(1);
    expect(updates[0].active).toBe(true);

    // 0.30 < 0.35 -> rejected (treated as null / no hand)
    h.setResult({
      landmarks: [palm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.3 }]],
    });
    h.tick(16);
    expect(updates).toHaveLength(2);
  });

  it("forwards null/no-hand frames to pointer engine every frame in pointer mode", async () => {
    const h = createPointerPipelineHarness();
    const updates: PointerUpdate[] = [];
    h.pipeline.events.on("pointer", (u) => updates.push(u));

    h.pipeline.setPointerMode(true);
    await h.pipeline.start();

    const palm = makeOpenPalm({ wristX: 0.5, wristY: 0.65 });
    h.setResult({
      landmarks: [palm.map((p) => ({ ...p }))],
      handedness: [[{ score: 0.95 }]],
    });
    h.tick(16);
    expect(updates).toHaveLength(1);
    expect(updates[0].active).toBe(true);

    // Hand disappears -> null frames still reach pointer engine every 16ms
    h.setResult({ landmarks: [], handedness: [] });
    h.tick(16);
    h.tick(16);
    expect(updates).toHaveLength(3);
  });

  it("forwards settings.pointerSmoothing to pointer engine via setSmoothing", async () => {
    const setSmoothing = vi.fn();
    const fakePointerEngine = {
      process: vi.fn(() => ({ update: null, commands: [] })),
      reset: vi.fn(),
      setSmoothing,
    };
    const createPointerEngineSpy = vi.fn(() => fakePointerEngine);

    const pipeline = createVisionPipeline(
      {
        wasmPath: "/mediapipe/wasm",
        modelAssetPath: "/models/hand_landmarker.task",
        engine: {
          settings: {
            pointerSmoothing: 0.7,
          },
        },
      },
      {
        createPointerEngine: createPointerEngineSpy,
      },
    );

    expect(createPointerEngineSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        minConfidence: 0.35,
        smoothing: 0.7,
      }),
    );

    pipeline.setSettings({
      enabled: {
        OPEN_PALM: true,
        SWIPE_LEFT: true,
        SWIPE_RIGHT: true,
        PINCH_VOLUME: true,
        MIC_MUTE: true,
        PEACE_SCROLL: true,
      },
      dwellScale: 1,
      debugHud: false,
      pointerSmoothing: 0.25,
    });

    expect(setSmoothing).toHaveBeenCalledWith(0.25);
  });

  it("closes superseded HandLandmarker without leaking when toggling pointer mode rapidly", async () => {
    const resolvers: Array<(lm: HandLandmarkerLike) => void> = [];
    const created: Array<{ detectForVideo: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
    const createLandmarker = vi.fn(
      () =>
        new Promise<HandLandmarkerLike>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const video: VideoElementLike = {
      srcObject: null,
      readyState: 4,
      videoWidth: 640,
      videoHeight: 480,
      muted: false,
      playsInline: false,
      play: vi.fn(async () => undefined),
      pause: vi.fn(),
    };

    const pipeline = createVisionPipeline(
      { wasmPath: "/mediapipe/wasm", modelAssetPath: "/models/hand_landmarker.task" },
      {
        createLandmarker,
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
        createVideoElement: () => video,
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => undefined,
      },
    );

    const startPromise = pipeline.start();
    const lm0 = { detectForVideo: vi.fn(() => ({ landmarks: [], handedness: [] })), close: vi.fn() };
    created.push(lm0);
    resolvers[0](lm0);
    await startPromise;

    // Rapid toggle ON then OFF before ON's landmarker resolves
    pipeline.setPointerMode(true);
    pipeline.setPointerMode(false);
    // Notice: ON started a createLandmarker(0.35), OFF sees landmarker !== null && landmarkerConfidence === 0.5,
    // wait: if OFF also triggers createLandmarker or if ON's landmarker resolves after OFF:
    const lm1 = { detectForVideo: vi.fn(() => ({ landmarks: [], handedness: [] })), close: vi.fn() };
    created.push(lm1);
    resolvers[1](lm1);
    await Promise.resolve();
    await Promise.resolve();

    // lm1 (0.35) was superseded by toggling back to false, so it MUST be closed immediately!
    expect(lm1.close).toHaveBeenCalledTimes(1);
    expect(lm0.close).not.toHaveBeenCalled();

    pipeline.stop();
    expect(lm0.close).toHaveBeenCalledTimes(1);
  });
});
