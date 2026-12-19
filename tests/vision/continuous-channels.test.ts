import { describe, expect, it } from "vitest";
import type { ContinuousChannelUpdate, GestureEvent } from "../../src/contracts/gestures";
import { createGestureEngine, createVolumeDispatchThrottle } from "../../src/vision";
import {
  createPeaceFrame,
  createPinchFrame,
  generateHoldSequence,
  generatePeaceScrollSequence,
  generatePinchDragSequence,
  type SyntheticFrame,
} from "../helpers/synthetic";

function feedAll(
  engine: ReturnType<typeof createGestureEngine>,
  frames: SyntheticFrame[]
): { gestures: GestureEvent[]; continuous: ContinuousChannelUpdate[] } {
  const gestures: GestureEvent[] = [];
  const continuous: ContinuousChannelUpdate[] = [];
  for (const f of frames) {
    const res = engine.process(f.landmarks, f.nowMs);
    gestures.push(...res.gestures);
    continuous.push(...res.continuous);
  }
  return { gestures, continuous };
}

describe("Continuous channels: PINCH_VOLUME and PEACE_SCROLL (STATE_MACHINE.md)", () => {
  it("respects the PINCH_VOLUME dead zone (|y0 - y| < 0.02 -> value = v0)", () => {
    const engine = createGestureEngine({ initialVolume: 0.5 });

    // Lock in pinch at midpointY = 0.50 (dwell 400ms + 3 stable frames -> 550ms)
    const lockFrames = generateHoldSequence(
      () => createPinchFrame({ midpointX: 0.5, midpointY: 0.5, pinchRatio: 0.14 }),
      { startMs: 0, durationMs: 550, stepMs: 34 }
    );
    const lockOut = feedAll(engine, lockFrames);
    expect(engine.getState()).toBe("CONTINUOUS_ACTIVE");
    expect(lockOut.continuous.some((u) => u.channel === "volume" && u.active)).toBe(true);

    // Move slightly within dead zone (+/- 0.015 < 0.02)
    let t = lockFrames[lockFrames.length - 1].nowMs + 34;
    const offsets = [0.005, 0.012, 0.018, -0.01, -0.019, 0.0];
    for (const dy of offsets) {
      const res = engine.process(
        createPinchFrame({ midpointX: 0.5, midpointY: 0.5 + dy, pinchRatio: 0.14 }),
        t
      );
      t += 34;
      expect(res.continuous).toHaveLength(1);
      expect(res.continuous[0].channel).toBe("volume");
      expect(res.continuous[0].active).toBe(true);
      expect(res.continuous[0].value).toBeCloseTo(0.5, 5);
    }

    // Move outside dead zone (y = 0.40 -> y0 - y = +0.10 -> v0 + 0.20 = 0.70)
    const outsideRes = engine.process(
      createPinchFrame({ midpointX: 0.5, midpointY: 0.4, pinchRatio: 0.14 }),
      t
    );
    expect(outsideRes.continuous[0].value).toBeCloseTo(0.7, 2);
  });

  it("interpolates continuous pinch volume smoothly across upward drag with no jitter spikes", () => {
    const engine = createGestureEngine({ initialVolume: 0.3, useFilter: true });

    // Dwell at y=0.50 (wristY=0.72 < 0.75 typing zone) for 550ms,
    // then drag smoothly upward to y=0.20 over 900ms with synthetic jitter,
    // then open fingers wide for 250ms so the One-Euro filtered tips cross the 0.40 exit ratio.
    const frames = generatePinchDragSequence({
      startMs: 0,
      dwellMs: 550,
      dragMs: 900,
      holdAfterMs: 150,
      releaseMs: 250,
      startY: 0.5,
      endY: 0.2,
      pinchRatio: 0.14,
      releasePinchRatio: 0.55,
      stepMs: 34,
      jitterAmplitude: 0.008,
      seed: 1234,
    });

    const { continuous } = feedAll(engine, frames);
    const activeUpdates = continuous.filter((u) => u.channel === "volume" && u.active);
    const releaseUpdates = continuous.filter((u) => u.channel === "volume" && !u.active);

    expect(activeUpdates.length).toBeGreaterThan(20);
    expect(releaseUpdates.length).toBeGreaterThanOrEqual(1);

    // Every emitted value must stay clamped in [0, 1]
    for (const u of activeUpdates) {
      expect(u.value).toBeGreaterThanOrEqual(0);
      expect(u.value).toBeLessThanOrEqual(1);
    }

    // First active value starts near initialVolume (0.3); final active value rises near 0.3 + (0.55-0.25)*2 = 0.9
    expect(activeUpdates[0].value).toBeCloseTo(0.3, 1);
    const finalActive = activeUpdates[activeUpdates.length - 1].value;
    expect(finalActive).toBeGreaterThan(0.75);
    expect(finalActive).toBeLessThanOrEqual(0.95);

    // Check smoothness: no sudden jitter spikes between consecutive frames
    let maxStep = 0;
    for (let i = 1; i < activeUpdates.length; i++) {
      const step = Math.abs(activeUpdates[i].value - activeUpdates[i - 1].value);
      if (step > maxStep) maxStep = step;
    }
    // Ideal linear step over ~27 frames for delta 0.60 is ~0.022/frame; with filter, spikes must stay well below 0.10
    expect(maxStep).toBeLessThan(0.1);
  });

  it("enforces pinch hysteresis (stays active at 0.34, releases above 0.40 into 300ms cooldown)", () => {
    const engine = createGestureEngine({ initialVolume: 0.5 });

    const lockFrames = generateHoldSequence(
      () => createPinchFrame({ midpointX: 0.5, midpointY: 0.5, pinchRatio: 0.15 }),
      { startMs: 0, durationMs: 550, stepMs: 34 }
    );
    feedAll(engine, lockFrames);
    expect(engine.getState()).toBe("CONTINUOUS_ACTIVE");

    let t = lockFrames[lockFrames.length - 1].nowMs + 34;

    // Widen pinch to 0.34 (above 0.28 enter, below 0.40 exit) -> MUST stay active
    const midWide = engine.process(
      createPinchFrame({ midpointX: 0.5, midpointY: 0.45, pinchRatio: 0.34 }),
      t
    );
    expect(midWide.state).toBe("CONTINUOUS_ACTIVE");
    expect(midWide.continuous.some((u) => u.active)).toBe(true);

    // Release pinch (> 0.40) -> MUST exit to COOLDOWN and emit active: false
    t += 34;
    const released = engine.process(
      createPinchFrame({ midpointX: 0.5, midpointY: 0.45, pinchRatio: 0.48 }),
      t
    );
    expect(released.state).toBe("COOLDOWN");
    expect(released.continuous.some((u) => u.channel === "volume" && u.active === false)).toBe(true);

    // Inside 300ms cooldown (e.g. t + 150ms), re-pinching must NOT start dwelling yet
    const duringCd = engine.process(
      createPinchFrame({ midpointX: 0.5, midpointY: 0.45, pinchRatio: 0.14 }),
      t + 150
    );
    expect(duringCd.state).toBe("COOLDOWN");
  });

  it("handles PEACE_SCROLL dwell (250ms), dead zone (0.03), and signed velocity mapping [-1, 1]", () => {
    const engine = createGestureEngine();

    // Lock in peace at wristY = 0.55 (dwell 250ms + 3 stable frames -> 400ms)
    const lockFrames = generateHoldSequence(
      () => createPeaceFrame({ wristX: 0.5, wristY: 0.55 }),
      { startMs: 0, durationMs: 400, stepMs: 34 }
    );
    feedAll(engine, lockFrames);
    expect(engine.getState()).toBe("CONTINUOUS_ACTIVE");

    let t = lockFrames[lockFrames.length - 1].nowMs + 34;

    // Inside dead zone (|dy| = 0.02 < 0.03) -> velocity === 0
    const deadZoneRes = engine.process(createPeaceFrame({ wristX: 0.5, wristY: 0.53 }), t);
    expect(deadZoneRes.continuous).toHaveLength(1);
    expect(deadZoneRes.continuous[0].channel).toBe("scroll");
    expect(deadZoneRes.continuous[0].active).toBe(true);
    expect(deadZoneRes.continuous[0].value).toBe(0);

    // Move up by 0.10 -> (y0 - y) * 4 = +0.40
    t += 34;
    const upRes = engine.process(createPeaceFrame({ wristX: 0.5, wristY: 0.45 }), t);
    expect(upRes.continuous[0].value).toBeCloseTo(0.4, 2);

    // Move down by 0.15 -> (y0 - y) * 4 = -0.60
    t += 34;
    const downRes = engine.process(createPeaceFrame({ wristX: 0.5, wristY: 0.7 }), t);
    expect(downRes.continuous[0].value).toBeCloseTo(-0.6, 2);

    // Full sequence check with release
    const seqEngine = createGestureEngine();
    const seq = generatePeaceScrollSequence({
      startMs: 0,
      dwellMs: 360,
      dragMs: 400,
      releaseMs: 100,
      startY: 0.55,
      endY: 0.35,
      stepMs: 34,
    });
    const seqOut = feedAll(seqEngine, seq);
    const activeScroll = seqOut.continuous.filter((u) => u.channel === "scroll" && u.active);
    const inactiveScroll = seqOut.continuous.filter((u) => u.channel === "scroll" && !u.active);
    expect(activeScroll.length).toBeGreaterThan(5);
    expect(inactiveScroll.length).toBeGreaterThanOrEqual(1);
    expect(activeScroll[activeScroll.length - 1].value).toBeGreaterThan(0.5);
  });

  it("throttles volume IPC dispatch to 20Hz (50ms) and minimum delta >= 0.01", () => {
    const throttle = createVolumeDispatchThrottle();
    // First update dispatches immediately
    expect(throttle.shouldDispatch(0.5, 1000)).toBe(true);
    // Too soon (< 50ms) even with large delta -> blocked
    expect(throttle.shouldDispatch(0.8, 1030)).toBe(false);
    // Elapsed >= 50ms but delta < 0.01 -> blocked
    expect(throttle.shouldDispatch(0.505, 1060)).toBe(false);
    // Elapsed >= 50ms and delta >= 0.01 -> allowed
    expect(throttle.shouldDispatch(0.52, 1060)).toBe(true);
  });
});
