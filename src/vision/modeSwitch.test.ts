import { describe, expect, it, vi } from "vitest";
import type { Landmarks21, Point3 } from "../contracts/gestures";
import {
  createModeSwitchDetector,
  DEFAULT_MODE_SWITCH_CONFIG,
  isShakaPose,
  isSidewaysThumbPose,
  type ModeSwitchDetection,
} from "./modeSwitch";
import {
  createVisionPipeline,
  type HandLandmarkerLike,
  type MediaStreamLike,
  type VideoElementLike,
} from "./pipeline";
import { makeFist, makeOpenPalm, makePeace } from "./testHelpers";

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

function makeShaka(overrides?: { palmBackwards?: boolean }): Landmarks21 {
  const pts = makeOpenPalm().map((p) => ({ ...p }));
  curlFinger(pts, 5, 6, 7, 8);
  curlFinger(pts, 9, 10, 11, 12);
  curlFinger(pts, 13, 14, 15, 16);
  if (overrides?.palmBackwards) {
    // Flip x around wrist to simulate palm facing away from camera
    const wx = pts[0].x;
    for (let i = 1; i < pts.length; i++) {
      pts[i] = { x: wx - (pts[i].x - wx), y: pts[i].y, z: -pts[i].z };
    }
  }
  return pts;
}

function makeThumbsUp(): Landmarks21 {
  const pts = makeFist().map((p) => ({ ...p }));
  // Extend thumb upward away from index MCP
  pts[2] = { x: pts[0].x - 0.06, y: pts[0].y - 0.14, z: 0 };
  pts[3] = { x: pts[0].x - 0.08, y: pts[0].y - 0.22, z: 0 };
  pts[4] = { x: pts[0].x - 0.10, y: pts[0].y - 0.30, z: 0 };
  return pts;
}

function makeSidewaysThumb(direction: "left" | "right" = "left"): Landmarks21 {
  const pts = makeFist().map((p) => ({ ...p }));
  const sign = direction === "left" ? -1 : 1;
  pts[2] = { x: pts[0].x + sign * 0.10, y: pts[0].y - 0.10, z: 0 };
  pts[3] = { x: pts[0].x + sign * 0.18, y: pts[0].y - 0.10, z: 0 };
  pts[4] = { x: pts[0].x + sign * 0.26, y: pts[0].y - 0.10, z: 0 };
  return pts;
}

function makeTiltedThumb45(): Landmarks21 {
  const pts = makeFist().map((p) => ({ ...p }));
  pts[2] = { x: pts[0].x - 0.10, y: pts[0].y - 0.10, z: 0 };
  pts[3] = { x: pts[0].x - 0.16, y: pts[0].y - 0.16, z: 0 };
  pts[4] = { x: pts[0].x - 0.22, y: pts[0].y - 0.22, z: 0 };
  return pts;
}

function makeThumbDown(): Landmarks21 {
  const pts = makeFist().map((p) => ({ ...p }));
  pts[2] = { x: pts[0].x - 0.10, y: pts[0].y - 0.10, z: 0 };
  pts[3] = { x: pts[0].x - 0.11, y: pts[0].y - 0.02, z: 0 };
  pts[4] = { x: pts[0].x - 0.12, y: pts[0].y + 0.06, z: 0 };
  return pts;
}

describe("modeSwitch (SHAKA detector, v16)", () => {
  it("exposes spec v16 thresholds in DEFAULT_MODE_SWITCH_CONFIG", () => {
    expect(DEFAULT_MODE_SWITCH_CONFIG.holdMs).toBe(1200);
    expect(DEFAULT_MODE_SWITCH_CONFIG.dropoutToleranceMs).toBe(150);
    expect(DEFAULT_MODE_SWITCH_CONFIG.decayMs).toBe(200);
    expect(DEFAULT_MODE_SWITCH_CONFIG.lockoutMs).toBe(2000);
    expect(DEFAULT_MODE_SWITCH_CONFIG.releaseRequiredMs).toBe(300);
    expect(DEFAULT_MODE_SWITCH_CONFIG.pinkyExtendedRatio).toBe(1.08);
    expect(DEFAULT_MODE_SWITCH_CONFIG.curledRatio).toBe(1.0);
  });

  it("classifies SHAKA regardless of palm orientation and rejects fist, open palm, thumbs-up, and peace", () => {
    expect(isShakaPose(makeShaka())).toBe(true);
    expect(isShakaPose(makeShaka({ palmBackwards: true }))).toBe(true);

    expect(isShakaPose(makeFist())).toBe(false);
    expect(isShakaPose(makeOpenPalm())).toBe(false);
    expect(isShakaPose(makeThumbsUp())).toBe(false);
    expect(isShakaPose(makePeace())).toBe(false);
  });

  it("other poses never advance progress", () => {
    const detector = createModeSwitchDetector();
    const poses = [makeFist(), makeOpenPalm(), makeThumbsUp(), makePeace()];

    for (const pose of poses) {
      detector.reset();
      for (let t = 0; t <= 2000; t += 50) {
        const res = detector.process(pose, t);
        expect(res.progress).toBe(0);
        expect(res.fired).toBe(false);
        expect(res.hand).toEqual({ x: pose[9].x, y: pose[9].y });
      }
    }
  });

  it("shaka held 1.2 s fires once and reports hand position", () => {
    const detector = createModeSwitchDetector();
    const shaka = makeShaka();

    const r0 = detector.process(shaka, 1000);
    expect(r0.progress).toBe(0);
    expect(r0.fired).toBe(false);
    expect(r0.hand).toEqual({ x: shaka[9].x, y: shaka[9].y });

    const rMid = detector.process(shaka, 1600);
    expect(rMid.progress).toBeCloseTo(0.5, 5);
    expect(rMid.fired).toBe(false);

    const rAlmost = detector.process(shaka, 2150);
    expect(rAlmost.progress).toBeCloseTo(1150 / 1200, 5);
    expect(rAlmost.fired).toBe(false);

    const rFire = detector.process(shaka, 2200);
    expect(rFire.progress).toBe(1);
    expect(rFire.fired).toBe(true);
    expect(rFire.hand).toEqual({ x: shaka[9].x, y: shaka[9].y });
  });

  it("shaka held 1.0 s then released does not fire and decays back to 0 within 200 ms", () => {
    const detector = createModeSwitchDetector();
    const shaka = makeShaka();
    const fist = makeFist();

    detector.process(shaka, 1000);
    const r1000 = detector.process(shaka, 2000);
    expect(r1000.progress).toBeCloseTo(1000 / 1200, 5);
    expect(r1000.fired).toBe(false);

    // Released for 250 ms -> never fires, decays to 0 within 200 ms
    const rRel100 = detector.process(fist, 2100);
    expect(rRel100.fired).toBe(false);

    const rRel200 = detector.process(fist, 2200);
    expect(rRel200.fired).toBe(false);
    expect(rRel200.progress).toBe(0);

    // Null hand also yields hand: null
    const rNull = detector.process(null, 2250);
    expect(rNull.progress).toBe(0);
    expect(rNull.fired).toBe(false);
    expect(rNull.hand).toBeNull();
  });

  it("tolerates 100 ms dropout without resetting, but 300 ms dropout resets progress", () => {
    const detector = createModeSwitchDetector();
    const shaka = makeShaka();

    // Hold 600 ms
    detector.process(shaka, 1000);
    const r600 = detector.process(shaka, 1600);
    expect(r600.progress).toBeCloseTo(0.5, 5);

    // 100 ms dropout (<= 150 ms tolerated)
    const rDrop = detector.process(null, 1700);
    expect(rDrop.fired).toBe(false);
    expect(rDrop.progress).toBeCloseTo(0.5, 5);

    // Resume shaka for 600 ms more -> total shaka hold = 1200 ms -> fires
    const rResume = detector.process(shaka, 1720);
    expect(rResume.fired).toBe(false);
    const rFire = detector.process(shaka, 2320);
    expect(rFire.fired).toBe(true);

    // Reset and test 300 ms dropout
    detector.reset();
    detector.process(shaka, 3000);
    detector.process(shaka, 3600); // 600 ms held

    // 300 ms dropout (> 150 ms) resets hold
    const rLongDrop = detector.process(null, 3900);
    expect(rLongDrop.progress).toBe(0);
    expect(rLongDrop.fired).toBe(false);

    // Resuming shaka starts from 0 (600 ms later is only 0.5, does not fire)
    detector.process(shaka, 3950);
    const rAfterReset = detector.process(shaka, 4550);
    expect(rAfterReset.progress).toBeCloseTo(0.5, 5);
    expect(rAfterReset.fired).toBe(false);
  });

  it("shaka held continuously for 5 s fires only once", () => {
    const detector = createModeSwitchDetector();
    const shaka = makeShaka();
    let fireCount = 0;

    for (let t = 0; t <= 5000; t += 50) {
      const res = detector.process(shaka, t);
      if (res.fired) fireCount += 1;
    }
    expect(fireCount).toBe(1);
  });

  it("requires 2 s lockout AND 300 ms continuous release before re-arming", () => {
    const detector = createModeSwitchDetector();
    const shaka = makeShaka();
    const fist = makeFist();

    // First fire at t = 1200
    detector.process(shaka, 0);
    const firstFire = detector.process(shaka, 1200);
    expect(firstFire.fired).toBe(true);

    // Hold shaka past 2s lockout without releasing -> still locked
    const duringLockout = detector.process(shaka, 3500);
    expect(duringLockout.progress).toBe(0);
    expect(duringLockout.fired).toBe(false);

    // Release for only 200 ms (< 300 ms) -> NOT enough to re-arm
    detector.process(fist, 3550);
    detector.process(fist, 3750);
    const tooEarly = detector.process(shaka, 3800);
    expect(tooEarly.progress).toBe(0);
    expect(tooEarly.fired).toBe(false);
    const stillLocked = detector.process(shaka, 5200);
    expect(stillLocked.progress).toBe(0);
    expect(stillLocked.fired).toBe(false);

    // Now release for >= 300 ms (after lockout already expired) -> re-arms!
    detector.process(fist, 5250);
    detector.process(fist, 5550); // 300 ms released

    // New 1.2 s hold fires a second time
    detector.process(shaka, 5600);
    const rMid = detector.process(shaka, 6200);
    expect(rMid.progress).toBeCloseTo(0.5, 5);
    const secondFire = detector.process(shaka, 6800);
    expect(secondFire.fired).toBe(true);
  });
});

function createPipelineTestHarness() {
  let nowMs = 1000;
  let rafIdCounter = 0;
  const rafQueue = new Map<number, (ts: number) => void>();

  const getUserMedia = vi.fn(async (): Promise<MediaStreamLike> => ({
    getTracks: () => [{ stop: vi.fn() }],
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
    { wasmPath: "/mediapipe/wasm", modelAssetPath: "/models/hand_landmarker.task" },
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

  function stepFrame(dtMs: number, landmarks: Landmarks21 | null): void {
    nowMs += dtMs;
    nextResult = landmarks
      ? { landmarks: [landmarks.map((p) => ({ ...p }))], handedness: [[{ score: 0.9 }]] }
      : { landmarks: [], handedness: [] };
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(nowMs);
    }
  }

  return { pipeline, stepFrame };
}

describe("pipeline modeSwitch integration", () => {
  it("emits modeSwitch at <= 30 Hz while holding shaka, emits fired, and emits progress 0 once afterwards in all modes", async () => {
    const shaka = makeShaka();
    const fist = makeFist();
    const modes = ["gesture", "pointer", "window"] as const;

    for (const mode of modes) {
      const { pipeline, stepFrame } = createPipelineTestHarness();
      if (mode === "pointer") pipeline.setPointerMode(true);
      if (mode === "window") pipeline.setWindowMode(true);

      const events: Array<ModeSwitchDetection & { ts: number }> = [];
      let frames = 0;
      let ts = 1000;
      pipeline.events.on("modeSwitch", (e) => events.push({ ...e, ts }));
      pipeline.events.on("frame", () => {
        frames += 1;
      });

      await pipeline.start();

      // Advance at 60 Hz (16.67 ms per frame) in pointer/window, 34 ms in gesture
      const stepMs = mode === "gesture" ? 34 : 17;
      for (let elapsed = 0; elapsed <= 1300; elapsed += stepMs) {
        ts += stepMs;
        stepFrame(stepMs, shaka);
      }

      // Release with fist so trailing progress: 0 is emitted
      ts += stepMs;
      stepFrame(stepMs, fist);
      ts += stepMs;
      stepFrame(stepMs, fist);

      const firedEvents = events.filter((e) => e.fired);
      expect(firedEvents).toHaveLength(1);
      expect(firedEvents[0].progress).toBe(1);
      expect(firedEvents[0].hand).not.toBeNull();
      // Mirrored x = 1 - shaka[9].x
      expect(firedEvents[0].hand!.x).toBeCloseTo(1 - shaka[9].x, 4);
      expect(firedEvents[0].hand!.y).toBeCloseTo(shaka[9].y, 4);

      // Trailing clear event with progress 0 emitted once
      const zeroEvents = events.filter((e) => e.progress === 0 && !e.fired);
      expect(zeroEvents).toHaveLength(1);

      // Rate limit <= 30 Hz for non-fired progress > 0 events
      const progressEvents = events.filter((e) => e.progress > 0 && !e.fired);
      for (let i = 1; i < progressEvents.length; i++) {
        expect(progressEvents[i].ts - progressEvents[i - 1].ts).toBeGreaterThanOrEqual(33);
      }

      // Frame events still emitted normally
      expect(frames).toBeGreaterThan(0);

      pipeline.stop();
    }
  });
});

describe("modeSwitch (SIDEWAYS_THUMB detector & v20 shared lockout)", () => {
  it("classifies left and right sideways thumbs and rejects 45-deg tilt, upright, thumb-down, fist, open palm, peace, and shaka", () => {
    expect(isSidewaysThumbPose(makeSidewaysThumb("left"))).toBe(true);
    expect(isSidewaysThumbPose(makeSidewaysThumb("right"))).toBe(true);

    expect(isSidewaysThumbPose(makeTiltedThumb45())).toBe(false);
    expect(isSidewaysThumbPose(makeThumbsUp())).toBe(false);
    expect(isSidewaysThumbPose(makeThumbDown())).toBe(false);
    expect(isSidewaysThumbPose(makeFist())).toBe(false);
    expect(isSidewaysThumbPose(makeOpenPalm())).toBe(false);
    expect(isSidewaysThumbPose(makePeace())).toBe(false);
    expect(isSidewaysThumbPose(makeShaka())).toBe(false);

    // Sideways thumb must never classify as shaka
    expect(isShakaPose(makeSidewaysThumb("left"))).toBe(false);
    expect(isShakaPose(makeSidewaysThumb("right"))).toBe(false);
  });

  it("non-sideways poses never advance sideways detector and sideways thumb never advances shaka", () => {
    const detector = createModeSwitchDetector();
    const nonSideways = [
      makeThumbsUp(),
      makeFist(),
      makeOpenPalm(),
      makePeace(),
      makeTiltedThumb45(),
      makeThumbDown(),
    ];

    for (const pose of nonSideways) {
      detector.reset();
      for (let t = 0; t <= 1500; t += 50) {
        const res = detector.process(pose, t);
        expect(res.progress).toBe(0);
        expect(res.fired).toBe(false);
      }
    }

    // Shaka only advances kind 'cycle', never 'idle'
    detector.reset();
    for (let t = 0; t <= 1200; t += 50) {
      const res = detector.process(makeShaka(), t);
      if (res.progress > 0 || res.fired) {
        expect(res.kind).toBe("cycle");
      }
    }

    // Sideways thumb only advances kind 'idle', never 'cycle'
    for (const dir of ["left", "right"] as const) {
      detector.reset();
      const thumb = makeSidewaysThumb(dir);
      for (let t = 0; t <= 1200; t += 50) {
        const res = detector.process(thumb, t);
        if (res.progress > 0 || res.fired) {
          expect(res.kind).toBe("idle");
        }
      }
    }
  });

  it("sideways thumb held 1.2 s fires once with kind 'idle' and shaka fires with kind 'cycle'", () => {
    const detector = createModeSwitchDetector();
    const thumb = makeSidewaysThumb("right");

    const r0 = detector.process(thumb, 1000);
    expect(r0.progress).toBe(0);
    expect(r0.fired).toBe(false);

    const rMid = detector.process(thumb, 1600);
    expect(rMid.progress).toBeCloseTo(0.5, 5);
    expect(rMid.kind).toBe("idle");
    expect(rMid.fired).toBe(false);

    const rFire = detector.process(thumb, 2200);
    expect(rFire.progress).toBe(1);
    expect(rFire.fired).toBe(true);
    expect(rFire.kind).toBe("idle");
    expect(rFire.hand).toEqual({ x: thumb[9].x, y: thumb[9].y });
  });

  it("shares lockout and 300 ms release re-arm between shaka and sideways thumb", () => {
    const detector = createModeSwitchDetector();
    const shaka = makeShaka();
    const thumb = makeSidewaysThumb("left");
    const fist = makeFist();

    // Fire shaka at t = 1200
    detector.process(shaka, 0);
    const fire1 = detector.process(shaka, 1200);
    expect(fire1.fired).toBe(true);
    expect(fire1.kind).toBe("cycle");

    // Immediately switch to sideways thumb without releasing to neutral -> stays locked even past 2 s
    const lockedThumb1 = detector.process(thumb, 2500);
    expect(lockedThumb1.progress).toBe(0);
    expect(lockedThumb1.fired).toBe(false);
    const lockedThumb2 = detector.process(thumb, 3500);
    expect(lockedThumb2.progress).toBe(0);
    expect(lockedThumb2.fired).toBe(false);

    // Release to fist for 300 ms -> re-arms both
    detector.process(fist, 3550);
    detector.process(fist, 3850);

    // Now sideways thumb can progress and fire
    detector.process(thumb, 3900);
    const fire2 = detector.process(thumb, 5100);
    expect(fire2.fired).toBe(true);
    expect(fire2.kind).toBe("idle");

    // Immediately switch back to shaka without releasing -> locked out
    const lockedShaka = detector.process(shaka, 7500);
    expect(lockedShaka.progress).toBe(0);
    expect(lockedShaka.fired).toBe(false);

    // Release to fist for 300 ms -> shaka re-arms
    detector.process(fist, 7550);
    detector.process(fist, 7850);
    detector.process(shaka, 7900);
    const fire3 = detector.process(shaka, 9100);
    expect(fire3.fired).toBe(true);
    expect(fire3.kind).toBe("cycle");
  });
});

describe("pipeline v20 sideways-thumb & engine suppression", () => {
  it("runs both shaka (kind 'cycle') and sideways thumb (kind 'idle') in every mode including idle", async () => {
    const thumb = makeSidewaysThumb("left");
    const shaka = makeShaka();
    const fist = makeFist();
    const modes = ["gesture", "pointer", "window", "idle"] as const;

    for (const mode of modes) {
      const { pipeline, stepFrame } = createPipelineTestHarness();
      if (mode === "pointer") pipeline.setPointerMode(true);
      if (mode === "window") pipeline.setWindowMode(true);
      if (mode === "idle") pipeline.setIdle(true);

      const events: ModeSwitchDetection[] = [];
      pipeline.events.on("modeSwitch", (e) => events.push(e));
      await pipeline.start();

      const stepMs = mode === "idle" ? 100 : 34;
      for (let elapsed = 0; elapsed <= 1300; elapsed += stepMs) {
        stepFrame(stepMs, thumb);
      }
      stepFrame(stepMs, fist);

      const idleFired = events.filter((e) => e.fired && e.kind === "idle");
      expect(idleFired).toHaveLength(1);

      // Wait out 2s lockout + 300ms release, then fire shaka
      for (let elapsed = 0; elapsed < 2400; elapsed += stepMs) {
        stepFrame(stepMs, fist);
      }
      events.length = 0;
      for (let elapsed = 0; elapsed <= 1300; elapsed += stepMs) {
        stepFrame(stepMs, shaka);
      }
      const cycleFired = events.filter((e) => e.fired && e.kind === "cycle");
      expect(cycleFired).toHaveLength(1);

      pipeline.stop();
    }
  });

  it("suppresses gesture, pointer, and window engines while any mode-switch progress > 0 and resumes on progress 0", async () => {
    const thumb = makeSidewaysThumb("left");
    const palm = makeOpenPalm();

    // 1. Gesture mode: sideways thumb (fist-like) must not emit gesture/frame events while progress > 0
    {
      const { pipeline, stepFrame } = createPipelineTestHarness();
      const gestures: unknown[] = [];
      const frames: unknown[] = [];
      pipeline.events.on("gesture", (e) => gestures.push(e));
      pipeline.events.on("frame", (e) => frames.push(e));
      await pipeline.start();

      // First frame starts hold (progress === 0), subsequent frames have progress > 0
      stepFrame(34, thumb);
      frames.length = 0;
      gestures.length = 0;

      for (let i = 0; i < 15; i++) {
        stepFrame(34, thumb);
      }
      expect(gestures).toHaveLength(0);
      expect(frames).toHaveLength(0);

      // Release to open palm -> decays for 200ms then progress === 0 resumes
      for (let i = 0; i < 10; i++) {
        stepFrame(34, palm);
      }
      expect(frames.length).toBeGreaterThan(0);
      pipeline.stop();
    }

    // 2. Pointer mode: no pointer or pointerCommand emitted while progress > 0
    {
      const { pipeline, stepFrame } = createPipelineTestHarness();
      pipeline.setPointerMode(true);
      const pointers: unknown[] = [];
      const ptrCmds: unknown[] = [];
      pipeline.events.on("pointer", (e) => pointers.push(e));
      pipeline.events.on("pointerCommand", (e) => ptrCmds.push(e));
      await pipeline.start();

      stepFrame(20, thumb);
      pointers.length = 0;
      ptrCmds.length = 0;

      for (let i = 0; i < 15; i++) {
        stepFrame(20, thumb);
      }
      expect(pointers).toHaveLength(0);
      expect(ptrCmds).toHaveLength(0);

      for (let i = 0; i < 15; i++) {
        stepFrame(20, palm);
      }
      expect(pointers.length).toBeGreaterThan(0);
      pipeline.stop();
    }

    // 3. Window mode: no window or windowCommand emitted while progress > 0, and dwell gap does not misfire
    {
      const { pipeline, stepFrame } = createPipelineTestHarness();
      pipeline.setWindowMode(true);
      const windows: Array<{ phase: string; progress: number }> = [];
      const winCmds: Array<{ type: string }> = [];
      pipeline.events.on("window", (e) => windows.push({ phase: e.phase, progress: e.progress }));
      pipeline.events.on("windowCommand", (e) => winCmds.push({ type: e.type }));
      await pipeline.start();

      // Start upright thumbs-up dwell in window mode for 300ms (not enough to fire new_window)
      const thumbsUp = makeThumbsUp();
      for (let i = 0; i < 15; i++) {
        stepFrame(20, thumbsUp);
      }
      expect(winCmds.some((c) => c.type === "new_window")).toBe(false);

      // Interrupt with sideways thumb (progress > 0) for 900ms
      stepFrame(20, thumb);
      windows.length = 0;
      winCmds.length = 0;
      for (let i = 0; i < 45; i++) {
        stepFrame(20, thumb);
      }
      expect(windows).toHaveLength(0);
      expect(winCmds).toHaveLength(0);

      // Decay back to 0, then resume with thumbsUp for 1 frame -> must NOT immediately misfire new_window
      for (let i = 0; i < 12; i++) {
        stepFrame(20, palm);
      }
      winCmds.length = 0;
      stepFrame(20, thumbsUp);
      expect(winCmds.some((c) => c.type === "new_window")).toBe(false);

      pipeline.stop();
    }
  });
});
