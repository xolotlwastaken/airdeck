import { describe, expect, it, vi } from "vitest";
import type {
  ContinuousChannelUpdate,
  GestureEvent,
  Landmarks21,
  PerfStats,
  Point3,
  PointerUpdate,
  WindowCommand,
  WindowUpdate,
} from "../contracts/gestures";
import type { VisionFrameEvent } from "./eventBus";
import type { ModeSwitchDetection } from "./modeSwitch";
import {
  createVisionPipeline,
  type HandLandmarkerLike,
  type MediaStreamLike,
  type VideoElementLike,
} from "./pipeline";
import type { PointerCommand } from "./pointer";
import { makeFist, makeOpenPalm, makePinch, translateLandmarks } from "./testHelpers";

function curlFinger(pts: Point3[], mcp: number, pip: number, dip: number, tip: number): void {
  const wrist = pts[0];
  const pPip = pts[pip];
  pts[dip] = {
    x: (pPip.x + pts[mcp].x) / 2,
    y: (pPip.y + pts[mcp].y) / 2,
    z: pPip.z,
  };
  pts[tip] = {
    x: wrist.x + (pts[mcp].x - wrist.x) * 0.75,
    y: wrist.y + (pts[mcp].y - wrist.y) * 0.75,
    z: pPip.z,
  };
}

function makeShaka(): Landmarks21 {
  const pts = makeOpenPalm().map((p) => ({ ...p }));
  curlFinger(pts, 5, 6, 7, 8);
  curlFinger(pts, 9, 10, 11, 12);
  curlFinger(pts, 13, 14, 15, 16);
  return pts;
}

function createIdleHarness() {
  let nowMs = 1000;
  let rafIdCounter = 0;
  const rafQueue = new Map<number, (ts: number) => void>();

  const getUserMedia = vi.fn(async (): Promise<MediaStreamLike> => ({
    getTracks: () => [{ stop: vi.fn(), applyConstraints: vi.fn(async () => undefined) }],
  }));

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

  let nextResult: ReturnType<HandLandmarkerLike["detectForVideo"]> = {
    landmarks: [],
    handedness: [],
  };

  const landmarker: HandLandmarkerLike = {
    detectForVideo: vi.fn(() => nextResult),
    close: vi.fn(),
  };

  const pipeline = createVisionPipeline(
    {
      wasmPath: "/mediapipe/wasm",
      modelAssetPath: "/models/hand_landmarker.task",
      engine: {
        settings: {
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
        },
      },
    },
    {
      getUserMedia,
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
    landmarker,
    setResult: (res: ReturnType<HandLandmarkerLike["detectForVideo"]>) => {
      nextResult = res;
    },
    tick,
  };
}

describe("VisionPipeline Idle mode (v19)", () => {
  it("throttles hand detection to at most once per 100 ms in idle and restores full rate on leave", async () => {
    const h = createIdleHarness();
    h.pipeline.setIdle(true);
    expect(h.pipeline.isIdle()).toBe(true);
    await h.pipeline.start();

    h.setResult({
      landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });

    // First frame runs immediately
    h.tick(16);
    expect(h.landmarker.detectForVideo).toHaveBeenCalledTimes(1);

    // 33ms, 66ms, 99ms later -> still throttled (< 100ms)
    h.tick(33);
    h.tick(33);
    h.tick(33);
    expect(h.landmarker.detectForVideo).toHaveBeenCalledTimes(1);

    // 100ms total elapsed -> runs second inference
    h.tick(1);
    expect(h.landmarker.detectForVideo).toHaveBeenCalledTimes(2);

    // Leaving idle restores normal 33ms cadence
    h.pipeline.setIdle(false);
    expect(h.pipeline.isIdle()).toBe(false);
    h.tick(33);
    expect(h.landmarker.detectForVideo).toHaveBeenCalledTimes(3);
    h.tick(33);
    expect(h.landmarker.detectForVideo).toHaveBeenCalledTimes(4);
  });

  it("produces no gesture, continuous, pointer, window, frame events or commands for fist/open palm/swipe while idle", async () => {
    const h = createIdleHarness();
    const gestures: GestureEvent[] = [];
    const continuous: ContinuousChannelUpdate[] = [];
    const frames: VisionFrameEvent[] = [];
    const pointers: PointerUpdate[] = [];
    const pointerCommands: PointerCommand[] = [];
    const windows: WindowUpdate[] = [];
    const windowCommands: WindowCommand[] = [];

    h.pipeline.events.on("gesture", (e) => gestures.push(e));
    h.pipeline.events.on("continuous", (e) => continuous.push(e));
    h.pipeline.events.on("frame", (e) => frames.push(e));
    h.pipeline.events.on("pointer", (e) => pointers.push(e));
    h.pipeline.events.on("pointerCommand", (e) => pointerCommands.push(e));
    h.pipeline.events.on("window", (e) => windows.push(e));
    h.pipeline.events.on("windowCommand", (e) => windowCommands.push(e));

    h.pipeline.setIdle(true);
    await h.pipeline.start();

    // Hold open palm for 600ms (would normally trigger PLAY_PAUSE)
    h.setResult({
      landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });
    for (let i = 0; i < 6; i++) h.tick(100);

    // Hold fist for 600ms (would normally trigger MIC_MUTE)
    h.setResult({
      landmarks: [makeFist() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });
    for (let i = 0; i < 6; i++) h.tick(100);

    // Swipe open palm across screen
    for (let i = 0; i < 5; i++) {
      h.setResult({
        landmarks: [translateLandmarks(makeOpenPalm(), i * 0.12, 0) as Array<{ x: number; y: number; z: number }>],
        handedness: [[{ score: 0.9 }]],
      });
      h.tick(100);
    }

    expect(gestures).toHaveLength(0);
    expect(continuous).toHaveLength(0);
    expect(frames).toHaveLength(0);
    expect(pointers).toHaveLength(0);
    expect(pointerCommands).toHaveLength(0);
    expect(windows).toHaveLength(0);
    expect(windowCommands).toHaveLength(0);
  });

  it("still detects a held shaka and emits modeSwitch events while idle", async () => {
    const h = createIdleHarness();
    const modeSwitchEvents: ModeSwitchDetection[] = [];
    h.pipeline.events.on("modeSwitch", (e) => modeSwitchEvents.push(e));

    h.pipeline.setIdle(true);
    await h.pipeline.start();

    h.setResult({
      landmarks: [makeShaka() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });

    // 100ms per tick over 1400ms (> 1200ms holdMs)
    for (let i = 0; i < 15; i++) {
      h.tick(100);
    }

    expect(modeSwitchEvents.some((e) => e.progress > 0 && !e.fired)).toBe(true);
    expect(modeSwitchEvents.some((e) => e.fired)).toBe(true);
  });

  it("resets engine state cleanly when leaving idle so gestures re-enable with no stale dwell", async () => {
    const h = createIdleHarness();
    const gestures: GestureEvent[] = [];
    h.pipeline.events.on("gesture", (e) => gestures.push(e));

    await h.pipeline.start();

    // Start dwelling OPEN_PALM in normal mode (200ms < 350ms dwell)
    h.setResult({
      landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });
    for (let i = 0; i < 6; i++) h.tick(34);
    expect(gestures.some((g) => g.state === "TRIGGERED")).toBe(false);

    // Enter idle, then leave idle
    h.pipeline.setIdle(true);
    h.tick(100);
    h.pipeline.setIdle(false);
    gestures.length = 0;

    // A single 34ms tick after leaving idle must NOT immediately trigger from stale dwell
    h.tick(34);
    expect(gestures.some((g) => g.state === "TRIGGERED")).toBe(false);

    // Holding OPEN_PALM for full dwell (~400ms) after leaving idle triggers normally
    for (let i = 0; i < 14; i++) h.tick(34);
    expect(gestures.some((g) => g.type === "OPEN_PALM" && g.state === "TRIGGERED")).toBe(true);
  });

  it("idle wins over active window/pointer modes and setWindowMode/setPointerMode(true) implicitly leave idle", async () => {
    const h = createIdleHarness();
    const pointers: PointerUpdate[] = [];
    const pointerCommands: PointerCommand[] = [];
    const windows: WindowUpdate[] = [];
    const windowCommands: WindowCommand[] = [];

    h.pipeline.events.on("pointer", (e) => pointers.push(e));
    h.pipeline.events.on("pointerCommand", (e) => pointerCommands.push(e));
    h.pipeline.events.on("window", (e) => windows.push(e));
    h.pipeline.events.on("windowCommand", (e) => windowCommands.push(e));

    await h.pipeline.start();

    // Start in pointer mode with a pinch (button down)
    h.pipeline.setPointerMode(true);
    h.setResult({
      landmarks: [makePinch() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });
    for (let i = 0; i < 4; i++) h.tick(20);
    expect(pointers.length).toBeGreaterThan(0);

    // Entering idle must release/silence pointer mode
    pointers.length = 0;
    pointerCommands.length = 0;
    h.pipeline.setIdle(true);
    expect(h.pipeline.isIdle()).toBe(true);
    expect(h.pipeline.isPointerMode()).toBe(false);

    for (let i = 0; i < 5; i++) h.tick(100);
    expect(pointers).toHaveLength(0);
    expect(pointerCommands.filter((c) => !(c.type === "button" && c.action === "up"))).toHaveLength(0);

    // setWindowMode(true) while idle implicitly leaves idle
    h.pipeline.setWindowMode(true);
    expect(h.pipeline.isIdle()).toBe(false);
    expect(h.pipeline.isWindowMode()).toBe(true);
    h.tick(20);
    expect(windows.length).toBeGreaterThan(0);

    // Entering idle while windowMode is on silences window engine
    windows.length = 0;
    windowCommands.length = 0;
    h.pipeline.setIdle(true);
    expect(h.pipeline.isIdle()).toBe(true);
    expect(h.pipeline.isWindowMode()).toBe(false);
    for (let i = 0; i < 5; i++) h.tick(100);
    expect(windows).toHaveLength(0);
    expect(windowCommands).toHaveLength(0);

    // setPointerMode(true) while idle implicitly leaves idle
    h.pipeline.setPointerMode(true);
    expect(h.pipeline.isIdle()).toBe(false);
    expect(h.pipeline.isPointerMode()).toBe(true);
    h.tick(20);
    expect(pointers.length).toBeGreaterThan(0);
  });

  it("emits perf stats with mode 'idle' at ~10 fps while idle", async () => {
    const h = createIdleHarness();
    const perfEvents: PerfStats[] = [];
    h.pipeline.events.on("perf", (p) => perfEvents.push(p));

    h.pipeline.setIdle(true);
    await h.pipeline.start();

    h.setResult({
      landmarks: [makeOpenPalm() as Array<{ x: number; y: number; z: number }>],
      handedness: [[{ score: 0.9 }]],
    });

    // 12 ticks of 100ms -> 1.1s elapsed after first frame
    for (let i = 0; i < 12; i++) {
      h.tick(100);
    }

    expect(perfEvents.length).toBeGreaterThanOrEqual(1);
    const first = perfEvents[0];
    expect(first.mode as string).toBe("idle");
    expect(first.fps).toBeLessThanOrEqual(12);
    expect(first.handFound).toBe(true);
  });
});
