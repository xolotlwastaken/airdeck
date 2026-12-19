import { describe, expect, it, vi } from "vitest";
import type {
  ContinuousChannelUpdate,
  GestureEvent,
  Landmarks21,
  PerfStats,
  WindowCommand,
  WindowUpdate,
} from "../contracts/gestures";
import { createVisionEventBus } from "./eventBus";
import {
  createVisionPipeline,
  type HandLandmarkerLike,
  type MediaStreamLike,
  type VideoElementLike,
} from "./pipeline";
import type { PointerCommand } from "./pointer";
import { makeOpenPalm, makePinch } from "./testHelpers";

interface FakeWindowModeEngine {
  process: ReturnType<
    typeof vi.fn<
      (
        landmarks: Landmarks21 | null,
        nowMs: number,
      ) => { update: WindowUpdate | null; commands: WindowCommand[] }
    >
  >;
  setWindowCount: ReturnType<typeof vi.fn<(n: number) => void>>;
  setTileCount: ReturnType<typeof vi.fn<(n: number) => void>>;
  setWindowRects: ReturnType<typeof vi.fn<(rects: unknown[]) => void>>;
  reset: ReturnType<typeof vi.fn<() => void>>;
}

function makeWindowUpdate(overrides: Partial<WindowUpdate> = {}): WindowUpdate {
  return {
    phase: "idle",
    selectedIndex: 0,
    windowCount: 3,
    progress: 0,
    dragDx: 0,
    dragDy: 0,
    snapZone: null,
    launcherIndex: 0,
    tileCount: 0,
    hand: { x: 0.5, y: 0.5, z: 0 },
    tracking: "live",
    timestamp: 1000,
    ...overrides,
  };
}

function createWindowModeHarness(options?: {
  withVfc?: boolean;
  withApplyConstraints?: boolean;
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

  const getUserMedia = vi.fn(async (_constraints: MediaStreamConstraints): Promise<MediaStreamLike> => {
    const track: {
      stop: ReturnType<typeof vi.fn<() => void>>;
      applyConstraints?: ReturnType<typeof vi.fn<(constraints: MediaTrackConstraints) => Promise<void>>>;
    } = {
      stop: vi.fn<() => void>(),
    };
    if (options?.withApplyConstraints) {
      track.applyConstraints = vi.fn<(constraints: MediaTrackConstraints) => Promise<void>>(
        async () => undefined,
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

  let nextEngineOutput: { update: WindowUpdate | null; commands: WindowCommand[] } = {
    update: null,
    commands: [],
  };

  const fakeWindowModeEngine: FakeWindowModeEngine = {
    process: vi.fn(() => nextEngineOutput),
    setWindowCount: vi.fn(),
    setTileCount: vi.fn(),
    setWindowRects: vi.fn(),
    reset: vi.fn(),
  };

  const pipeline = createVisionPipeline(
    {
      wasmPath: "/mediapipe/wasm",
      modelAssetPath: "/models/hand_landmarker.task",
    },
    {
      getUserMedia,
      createLandmarker,
      createVideoElement: () => video,
      createWindowModeEngine: () => fakeWindowModeEngine,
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
    fakeWindowModeEngine,
    getUserMedia,
    createLandmarker,
    createdLandmarkers,
    createdTracks,
    video,
    setResult: (res: ReturnType<HandLandmarkerLike["detectForVideo"]>) => {
      nextResult = res;
    },
    setEngineOutput: (out: { update: WindowUpdate | null; commands: WindowCommand[] }) => {
      nextEngineOutput = out;
    },
    tick,
  };
}

describe("VisionEventBus window mode events", () => {
  it("delivers window and windowCommand payloads and unsubscribes cleanly", () => {
    const bus = createVisionEventBus();
    const updates: WindowUpdate[] = [];
    const commands: WindowCommand[] = [];

    const offWindow = bus.on("window", (u) => updates.push(u));
    const offCmd = bus.on("windowCommand", (c) => commands.push(c));

    const sampleUpdate = makeWindowUpdate({ phase: "selecting", selectedIndex: 2 });
    const sampleCmd: WindowCommand = { type: "focus", index: 2 };

    bus.emit("window", sampleUpdate);
    bus.emit("windowCommand", sampleCmd);

    expect(updates).toEqual([sampleUpdate]);
    expect(commands).toEqual([sampleCmd]);

    offWindow();
    offCmd();

    bus.emit("window", sampleUpdate);
    bus.emit("windowCommand", sampleCmd);
    expect(updates).toHaveLength(1);
    expect(commands).toHaveLength(1);
  });

  it("clears window and windowCommand listeners on clear()", () => {
    const bus = createVisionEventBus();
    const updates: WindowUpdate[] = [];
    const commands: WindowCommand[] = [];

    bus.on("window", (u) => updates.push(u));
    bus.on("windowCommand", (c) => commands.push(c));
    bus.clear();

    bus.emit("window", makeWindowUpdate());
    bus.emit("windowCommand", { type: "close" });

    expect(updates).toHaveLength(0);
    expect(commands).toHaveLength(0);
  });
});

describe("VisionPipeline window mode", () => {
  it("routes frames to windowModeEngine, emits window/windowCommand, and disables gesture engine entirely", async () => {
    const h = createWindowModeHarness();
    const windowUpdates: WindowUpdate[] = [];
    const windowCommands: WindowCommand[] = [];
    const gestures: GestureEvent[] = [];
    const continuous: ContinuousChannelUpdate[] = [];
    const processSpy = vi.spyOn(h.pipeline.engine, "process");

    h.pipeline.events.on("window", (u) => windowUpdates.push(u));
    h.pipeline.events.on("windowCommand", (c) => windowCommands.push(c));
    h.pipeline.events.on("gesture", (g) => gestures.push(g));
    h.pipeline.events.on("continuous", (c) => continuous.push(c));

    h.pipeline.setWindowMode(true);
    expect(h.pipeline.isWindowMode()).toBe(true);

    await h.pipeline.start();

    const update1 = makeWindowUpdate({ phase: "selecting", selectedIndex: 1, timestamp: 1016 });
    const cmd1: WindowCommand = { type: "refresh_windows" };
    h.setEngineOutput({ update: update1, commands: [cmd1] });
    h.setResult({
      landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });

    h.tick(16);

    expect(h.fakeWindowModeEngine.process).toHaveBeenCalledTimes(1);
    expect(h.fakeWindowModeEngine.process.mock.calls[0][0]).not.toBeNull();
    expect(h.fakeWindowModeEngine.process.mock.calls[0][1]).toBe(1016);
    expect(windowUpdates).toEqual([update1]);
    expect(windowCommands).toEqual([cmd1]);
    expect(processSpy).not.toHaveBeenCalled();
    expect(gestures).toHaveLength(0);
    expect(continuous).toHaveLength(0);
  });

  it("delivers no-hand (null) frames every frame for coasting", async () => {
    const h = createWindowModeHarness();
    const coastUpdate = makeWindowUpdate({ tracking: "coasting", timestamp: 1016 });
    h.setEngineOutput({ update: coastUpdate, commands: [] });

    h.pipeline.setWindowMode(true);
    await h.pipeline.start();

    h.setResult({ landmarks: [], handedness: [] });
    h.tick(16);
    h.tick(16);

    expect(h.fakeWindowModeEngine.process).toHaveBeenCalledTimes(2);
    expect(h.fakeWindowModeEngine.process.mock.calls[0][0]).toBeNull();
    expect(h.fakeWindowModeEngine.process.mock.calls[1][0]).toBeNull();
  });

  it("uses no-throttle 60fps loop, rVFC, and 0.3 confidence camera+landmarker config", async () => {
    const h = createWindowModeHarness({ withVfc: true, withApplyConstraints: true });
    h.pipeline.setWindowMode(true);
    await h.pipeline.start();

    // Landmarker created with 0.3 confidence (Window Mode v2)
    expect(h.createLandmarker).toHaveBeenCalledWith(
      expect.objectContaining({
        minConfidence: 0.3,
      }),
    );

    // Camera requested 60fps
    expect(h.getUserMedia).toHaveBeenCalledWith({
      video: expect.objectContaining({
        frameRate: { ideal: 60, min: 30 },
      }),
      audio: false,
    });

    // Uses rVFC and processes 16ms frames without 33ms throttle
    expect(h.video.requestVideoFrameCallback).toHaveBeenCalled();
    h.setResult({
      landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.3 }]], // exactly 0.3 should pass
    });

    h.tick(16);
    h.tick(16);
    h.tick(16);
    expect(h.fakeWindowModeEngine.process).toHaveBeenCalledTimes(3);
    expect(h.fakeWindowModeEngine.process.mock.calls[0][0]).not.toBeNull();

    // Below 0.3 should be rejected (treated as null / no hand)
    h.setResult({
      landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.25 }]],
    });
    h.tick(16);
    expect(h.fakeWindowModeEngine.process).toHaveBeenCalledTimes(4);
    expect(h.fakeWindowModeEngine.process.mock.calls[3][0]).toBeNull();
  });

  it("switches pointer mode off cleanly (including releasing a held button) when window mode turns on", async () => {
    const h = createWindowModeHarness();
    const pointerCmds: PointerCommand[] = [];
    h.pipeline.events.on("pointerCommand", (c) => pointerCmds.push(c));

    h.pipeline.setPointerMode(true);
    await h.pipeline.start();

    // Trigger a pointer pinch down
    h.setResult({
      landmarks: [makePinch() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });
    h.tick(16);

    const downCmds = pointerCmds.filter((c) => c.type === "button" && c.action === "down");
    expect(downCmds).toHaveLength(1);

    // Turning window mode on must turn pointer mode off and release held button
    h.pipeline.setWindowMode(true);
    expect(h.pipeline.isWindowMode()).toBe(true);
    expect(h.pipeline.isPointerMode()).toBe(false);

    const upCmds = pointerCmds.filter((c) => c.type === "button" && c.action === "up");
    expect(upCmds).toHaveLength(1);
  });

  it("resets engine and emits drag_end with snap null when turned off during an active drag", async () => {
    const h = createWindowModeHarness();
    const windowCommands: WindowCommand[] = [];
    h.pipeline.events.on("windowCommand", (c) => windowCommands.push(c));

    h.pipeline.setWindowMode(true);
    await h.pipeline.start();

    h.setEngineOutput({
      update: makeWindowUpdate({ phase: "grabbing" }),
      commands: [{ type: "drag_begin" }],
    });
    h.setResult({
      landmarks: [makePinch() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });
    h.tick(16);

    expect(windowCommands).toEqual([{ type: "drag_begin" }]);

    h.pipeline.setWindowMode(false);
    expect(h.pipeline.isWindowMode()).toBe(false);
    expect(h.fakeWindowModeEngine.reset).toHaveBeenCalled();
    expect(windowCommands).toEqual([
      { type: "drag_begin" },
      { type: "drag_end", snap: null },
    ]);
  });

  it("does not emit drag_end when turned off without an active drag", async () => {
    const h = createWindowModeHarness();
    const windowCommands: WindowCommand[] = [];
    h.pipeline.events.on("windowCommand", (c) => windowCommands.push(c));

    h.pipeline.setWindowMode(true);
    await h.pipeline.start();

    h.pipeline.setWindowMode(false);
    expect(h.fakeWindowModeEngine.reset).toHaveBeenCalled();
    expect(windowCommands).toEqual([]);
  });

  it("forwards setWindowRects to windowModeEngine", () => {
    const h = createWindowModeHarness();
    const rects = [{ x: 0.1, y: 0.1, w: 0.4, h: 0.4 }, null];
    h.pipeline.setWindowRects(rects);
    expect(h.fakeWindowModeEngine.setWindowRects).toHaveBeenCalledWith(rects);
  });

  it("forwards setWindowCount and setTileCount to windowModeEngine", () => {
    const h = createWindowModeHarness();
    h.pipeline.setWindowCount(5);
    h.pipeline.setTileCount(8);

    expect(h.fakeWindowModeEngine.setWindowCount).toHaveBeenCalledWith(5);
    expect(h.fakeWindowModeEngine.setTileCount).toHaveBeenCalledWith(8);
  });

  it("releases active window drag on pause() and stop()", async () => {
    const h = createWindowModeHarness();
    const windowCommands: WindowCommand[] = [];
    h.pipeline.events.on("windowCommand", (c) => windowCommands.push(c));

    h.pipeline.setWindowMode(true);
    await h.pipeline.start();

    h.setEngineOutput({
      update: makeWindowUpdate({ phase: "grabbing" }),
      commands: [{ type: "drag_begin" }],
    });
    h.setResult({
      landmarks: [makePinch() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });
    h.tick(16);

    h.pipeline.pause();
    expect(windowCommands).toEqual([
      { type: "drag_begin" },
      { type: "drag_end", snap: null },
    ]);

    await h.pipeline.resume();
    h.tick(16);
    h.pipeline.stop();
    expect(windowCommands).toEqual([
      { type: "drag_begin" },
      { type: "drag_end", snap: null },
      { type: "drag_begin" },
      { type: "drag_end", snap: null },
    ]);
  });

  it("emits perf stats (~1 Hz) with fps, mean inferMs, delegate, handFound, and mode", async () => {
    let nowMs = 1000;
    const rafQueue = new Map<number, (ts: number) => void>();
    let rafIdCounter = 0;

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

    const landmarker: HandLandmarkerLike = {
      detectForVideo: vi.fn(() => {
        nowMs += 4; // simulate 4ms inference time
        return {
          landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
          handedness: [[{ score: 0.9 }]],
        };
      }),
      close: vi.fn(),
    };

    const pipeline = createVisionPipeline(
      { wasmPath: "/mediapipe/wasm", modelAssetPath: "/models/hand_landmarker.task" },
      {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
        createLandmarker: vi.fn(async () => landmarker),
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

    const perfEvents: PerfStats[] = [];
    pipeline.events.on("perf", (p) => perfEvents.push(p));

    pipeline.setWindowMode(true);
    await pipeline.start();

    // Run 50 frames spaced by ~20ms (+4ms infer = 24ms/frame -> >1s total)
    for (let i = 0; i < 50; i++) {
      nowMs += 20;
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) cb(nowMs);
    }

    expect(perfEvents.length).toBeGreaterThanOrEqual(1);
    const first = perfEvents[0];
    expect(first.mode).toBe("window");
    expect(first.delegate).toBe("GPU");
    expect(first.handFound).toBe(true);
    expect(first.fps).toBeGreaterThan(30);
    expect(first.inferMs).toBeCloseTo(4, 1);
  });

  it("falls back from GPU to CPU delegate on init failure and reports CPU in perf", async () => {
    let nowMs = 1000;
    const rafQueue = new Map<number, (ts: number) => void>();
    let rafIdCounter = 0;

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

    const landmarker: HandLandmarkerLike = {
      detectForVideo: vi.fn(() => ({ landmarks: [], handedness: [] })),
      close: vi.fn(),
    };

    const createLandmarker = vi.fn(async (params: { delegate: "GPU" | "CPU" }) => {
      if (params.delegate === "GPU") {
        throw new Error("GPU delegate init failed");
      }
      return landmarker;
    });

    const pipeline = createVisionPipeline(
      { wasmPath: "/mediapipe/wasm", modelAssetPath: "/models/hand_landmarker.task", delegate: "GPU" },
      {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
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

    const perfEvents: PerfStats[] = [];
    pipeline.events.on("perf", (p) => perfEvents.push(p));

    pipeline.setWindowMode(true);
    await pipeline.start();

    expect(createLandmarker).toHaveBeenCalledTimes(2);
    expect(createLandmarker.mock.calls[0][0].delegate).toBe("GPU");
    expect(createLandmarker.mock.calls[1][0].delegate).toBe("CPU");

    for (let i = 0; i < 65; i++) {
      nowMs += 16;
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) cb(nowMs);
    }

    expect(perfEvents.length).toBeGreaterThanOrEqual(1);
    expect(perfEvents[0].delegate).toBe("CPU");
    expect(perfEvents[0].handFound).toBe(false);
  });

  it("skips duplicate presentedFrames in rVFC and skips re-entrant detectForVideo", async () => {
    let nowMs = 1000;
    let vfcIdCounter = 0;
    const vfcQueue = new Map<number, (now: number, meta: { mediaTime?: number; presentedFrames?: number }) => void>();

    const video: VideoElementLike = {
      srcObject: null,
      readyState: 4,
      videoWidth: 640,
      videoHeight: 480,
      muted: false,
      playsInline: false,
      play: vi.fn(async () => undefined),
      pause: vi.fn(),
      requestVideoFrameCallback: vi.fn((cb) => {
        const id = ++vfcIdCounter;
        vfcQueue.set(id, cb);
        return id;
      }),
      cancelVideoFrameCallback: vi.fn((id: number) => {
        vfcQueue.delete(id);
      }),
    };

    const detectForVideo = vi.fn(() => {
      // Simulate re-entrant vFC firing while detectForVideo has not returned yet
      const entries = Array.from(vfcQueue.entries());
      for (const [, cb] of entries) {
        cb(nowMs + 1, { mediaTime: 1, presentedFrames: 99 });
      }
      return { landmarks: [], handedness: [] };
    });

    const pipeline = createVisionPipeline(
      { wasmPath: "/mediapipe/wasm", modelAssetPath: "/models/hand_landmarker.task" },
      {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
        createLandmarker: vi.fn(async () => ({ detectForVideo, close: vi.fn() })),
        createVideoElement: () => video,
        now: () => nowMs,
      },
    );

    pipeline.setWindowMode(true);
    await pipeline.start();

    // Frame 1 (presentedFrames = 1) -> runs
    nowMs += 16;
    let entries = Array.from(vfcQueue.entries());
    vfcQueue.clear();
    for (const [, cb] of entries) cb(nowMs, { mediaTime: 0.016, presentedFrames: 1 });
    expect(detectForVideo).toHaveBeenCalledTimes(1);

    // Duplicate presentedFrames = 1 -> skipped
    nowMs += 16;
    entries = Array.from(vfcQueue.entries());
    vfcQueue.clear();
    for (const [, cb] of entries) cb(nowMs, { mediaTime: 0.016, presentedFrames: 1 });
    expect(detectForVideo).toHaveBeenCalledTimes(1);

    // New frame (presentedFrames = 2) -> runs
    nowMs += 16;
    entries = Array.from(vfcQueue.entries());
    vfcQueue.clear();
    for (const [, cb] of entries) cb(nowMs, { mediaTime: 0.032, presentedFrames: 2 });
    expect(detectForVideo).toHaveBeenCalledTimes(2);
  });

  it("reuses the mirrored landmark buffer across frames instead of allocating per frame", async () => {
    const h = createWindowModeHarness();
    h.pipeline.setWindowMode(true);
    await h.pipeline.start();

    h.setResult({
      landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });
    h.tick(16);
    h.tick(16);

    expect(h.fakeWindowModeEngine.process).toHaveBeenCalledTimes(2);
    const firstArg = h.fakeWindowModeEngine.process.mock.calls[0][0];
    const secondArg = h.fakeWindowModeEngine.process.mock.calls[1][0];
    expect(firstArg).not.toBeNull();
    expect(secondArg).toBe(firstArg);
  });

  it("emits frame events only when subscribed or debugHud is on", async () => {
    const h = createWindowModeHarness();
    const emitSpy = vi.spyOn(h.pipeline.events, "emit");

    await h.pipeline.start();
    h.setResult({
      landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });

    // No frame subscriber, debugHud is false -> no "frame" emit
    h.tick(35);
    expect(emitSpy.mock.calls.filter(([name]) => name === "frame")).toHaveLength(0);

    // Enable debugHud -> "frame" emitted
    h.pipeline.setSettings({
      enabled: {
        OPEN_PALM: true,
        SWIPE_LEFT: true,
        SWIPE_RIGHT: true,
        PINCH_VOLUME: true,
        MIC_MUTE: true,
        PEACE_SCROLL: true,
      },
      dwellScale: 1,
      debugHud: true,
    });
    h.tick(35);
    expect(emitSpy.mock.calls.filter(([name]) => name === "frame")).toHaveLength(1);

    // Disable debugHud, add subscriber -> "frame" emitted
    h.pipeline.setSettings({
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
    });
    const off = h.pipeline.events.on("frame", () => {});
    h.tick(35);
    expect(emitSpy.mock.calls.filter(([name]) => name === "frame")).toHaveLength(2);
    off();
  });
});
