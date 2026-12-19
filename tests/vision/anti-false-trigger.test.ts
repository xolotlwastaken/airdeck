import { describe, expect, it } from "vitest";
import type { GestureEvent } from "../../src/contracts/gestures";
import { createGestureEngine } from "../../src/vision";
import {
  createFistFrame,
  createOpenPalmFrame,
  createPeaceFrame,
  createPinchFrame,
  createTypingZoneFrame,
  generateHoldSequence,
  generateTalkingSequence,
  generateWavingSequence,
  type SyntheticFrame,
} from "../helpers/synthetic";

function runSequence(
  engine: ReturnType<typeof createGestureEngine>,
  frames: SyntheticFrame[],
  confidence?: number
): GestureEvent[] {
  const allGestures: GestureEvent[] = [];
  for (const frame of frames) {
    const res = engine.process(
      frame.landmarks,
      frame.nowMs,
      confidence !== undefined ? { confidence } : undefined
    );
    allGestures.push(...res.gestures);
  }
  return allGestures;
}

describe("Anti-false-trigger rules (STATE_MACHINE.md)", () => {
  it("does NOT trigger on normal hand waving over 3 seconds", () => {
    const engine = createGestureEngine({ useFilter: true });
    const frames = generateWavingSequence({ startMs: 0, durationMs: 3000, stepMs: 34 });
    const events = runSequence(engine, frames);

    const activations = events.filter(
      (e) => e.state === "TRIGGERED" || e.state === "CONTINUOUS_ACTIVE"
    );
    expect(activations).toHaveLength(0);
  });

  it("does NOT trigger during conversational talking with hands over 3 seconds", () => {
    const engine = createGestureEngine({ useFilter: true });
    const frames = generateTalkingSequence({ startMs: 0, durationMs: 3000, stepMs: 34 });
    const events = runSequence(engine, frames);

    const activations = events.filter(
      (e) => e.state === "TRIGGERED" || e.state === "CONTINUOUS_ACTIVE"
    );
    expect(activations).toHaveLength(0);
  });

  it.each(["open_palm", "fist", "peace", "pinch"] as const)(
    "blocks %s when wrist is in the typing zone (wrist.y > 0.75)",
    (pose) => {
      const engine = createGestureEngine();
      const frames = generateHoldSequence(() => createTypingZoneFrame(pose, 0.82), {
        startMs: 0,
        durationMs: 1000,
        stepMs: 34,
      });
      const events = runSequence(engine, frames);

      const nonIdle = events.filter((e) => e.state !== "IDLE");
      expect(nonIdle).toHaveLength(0);
      expect(engine.getState()).toBe("IDLE");
    }
  );

  it("ignores frames when detection confidence < 0.6", () => {
    const engine = createGestureEngine();
    const frames = generateHoldSequence(() => createOpenPalmFrame(), {
      startMs: 0,
      durationMs: 1000,
      stepMs: 34,
    });
    const events = runSequence(engine, frames, 0.55);

    const triggered = events.filter((e) => e.state === "TRIGGERED");
    expect(triggered).toHaveLength(0);
  });

  it("cancels static dwell when hand speed exceeds 1.0 hand-widths/s", () => {
    const engine = createGestureEngine();
    // Hold steady fist for 250ms (well into 450ms dwell), then jerk hand rapidly (> 1.0 hw/s)
    // handSize ~= 0.16, so moving 0.015 per 34ms frame = 0.44 screens/s ~= 2.75 hand-widths/s
    const frames: SyntheticFrame[] = [];
    let t = 0;
    for (let i = 0; i < 8; i++) {
      frames.push({ landmarks: createFistFrame({ wristX: 0.4, wristY: 0.55 }), nowMs: t });
      t += 34;
    }
    // Confirm we actually entered DWELLING before the jerk
    const preEvents = runSequence(engine, frames);
    expect(preEvents.some((e) => e.state === "DWELLING" && e.type === "MIC_MUTE")).toBe(true);

    const jerkFrames: SyntheticFrame[] = [];
    for (let i = 1; i <= 10; i++) {
      const wx = 0.4 + i * 0.015;
      jerkFrames.push({ landmarks: createFistFrame({ wristX: wx, wristY: 0.55 }), nowMs: t });
      t += 34;
    }
    const postEvents = runSequence(engine, jerkFrames);
    expect(postEvents.some((e) => e.state === "TRIGGERED")).toBe(false);
    expect(postEvents.some((e) => e.state === "IDLE")).toBe(true);
    expect(engine.getState()).toBe("IDLE");
  });

  it("requires at least 3 consecutive stable frames before DWELLING starts", () => {
    const engine = createGestureEngine();
    const r1 = engine.process(createOpenPalmFrame(), 0);
    const r2 = engine.process(createOpenPalmFrame(), 34);
    expect(r1.state).toBe("IDLE");
    expect(r2.state).toBe("IDLE");

    const r3 = engine.process(createOpenPalmFrame(), 68);
    expect(r3.state).toBe("DWELLING");
    expect(r3.activeGesture).toBe("OPEN_PALM");
  });

  it("does not trigger when poses alternate every 2 frames", () => {
    const engine = createGestureEngine();
    const frames = generateHoldSequence(
      (_t, idx) => {
        const slot = Math.floor(idx / 2) % 3;
        if (slot === 0) return createOpenPalmFrame();
        if (slot === 1) return createFistFrame();
        return createPeaceFrame();
      },
      { startMs: 0, durationMs: 1500, stepMs: 34 }
    );
    const events = runSequence(engine, frames);
    expect(events.filter((e) => e.state !== "IDLE")).toHaveLength(0);
  });

  it("does not enter PINCH_VOLUME when thumb-index ratio stays above 0.28", () => {
    const engine = createGestureEngine();
    const frames = generateHoldSequence(() => createPinchFrame({ pinchRatio: 0.35 }), {
      startMs: 0,
      durationMs: 900,
      stepMs: 34,
    });
    const events = runSequence(engine, frames);
    expect(events.some((e) => e.type === "PINCH_VOLUME")).toBe(false);
  });
});
