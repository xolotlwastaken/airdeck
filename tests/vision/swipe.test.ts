import { describe, expect, it } from "vitest";
import type { GestureEvent } from "../../src/contracts/gestures";
import { createGestureEngine } from "../../src/vision";
import {
  generateSwipeSequence,
  generateSwipeWithReturnSequence,
  type SyntheticFrame,
} from "../helpers/synthetic";

function feed(engine: ReturnType<typeof createGestureEngine>, frames: SyntheticFrame[]): GestureEvent[] {
  const out: GestureEvent[] = [];
  for (const f of frames) {
    out.push(...engine.process(f.landmarks, f.nowMs).gestures);
  }
  return out;
}

describe("Swipe detection, cooldown, and return-stroke rejection (STATE_MACHINE.md)", () => {
  it("triggers SWIPE_RIGHT on fast open-palm horizontal swipe (> 1.6 screens/s, > 0.25 dx, >= 4 frames)", () => {
    const engine = createGestureEngine();
    const frames = generateSwipeSequence({
      direction: "right",
      pose: "open_palm",
      startMs: 0,
      stepMs: 34,
      frameCount: 7,
      velocityScreensPerSec: 2.2,
      verticalDriftRatio: 0.05,
    });
    const events = feed(engine, frames);
    const triggers = events.filter((e) => e.state === "TRIGGERED");

    expect(triggers).toHaveLength(1);
    expect(triggers[0].type).toBe("SWIPE_RIGHT");
    expect(triggers[0].action).toBe("NEXT_SLIDE");
  });

  it("triggers SWIPE_LEFT on fast peace-sign horizontal swipe", () => {
    const engine = createGestureEngine();
    const frames = generateSwipeSequence({
      direction: "left",
      pose: "peace",
      startMs: 0,
      stepMs: 34,
      frameCount: 7,
      velocityScreensPerSec: 2.2,
      verticalDriftRatio: 0.05,
    });
    const events = feed(engine, frames);
    const triggers = events.filter((e) => e.state === "TRIGGERED");

    expect(triggers).toHaveLength(1);
    expect(triggers[0].type).toBe("SWIPE_LEFT");
    expect(triggers[0].action).toBe("PREV_SLIDE");
  });

  it("rejects slow swipe below 1.6 screens/s velocity threshold", () => {
    const engine = createGestureEngine();
    const frames = generateSwipeSequence({
      direction: "right",
      pose: "open_palm",
      startMs: 0,
      stepMs: 34,
      frameCount: 12,
      velocityScreensPerSec: 1.0,
      verticalDriftRatio: 0.02,
    });
    const events = feed(engine, frames);
    expect(events.filter((e) => e.type === "SWIPE_RIGHT" && e.state === "TRIGGERED")).toHaveLength(0);
  });

  it("rejects diagonal swipe when vertical drift >= 40% of horizontal displacement", () => {
    const engine = createGestureEngine();
    const frames = generateSwipeSequence({
      direction: "right",
      pose: "open_palm",
      startMs: 0,
      stepMs: 34,
      frameCount: 7,
      velocityScreensPerSec: 2.2,
      verticalDriftRatio: 0.55,
      startY: 0.35,
    });
    const events = feed(engine, frames);
    expect(events.filter((e) => e.state === "TRIGGERED")).toHaveLength(0);
  });

  it("ignores opposite-direction return stroke within 300ms and obeys 800ms swipe cooldown", () => {
    const engine = createGestureEngine();
    const { all } = generateSwipeWithReturnSequence({
      direction: "right",
      pose: "open_palm",
      startMs: 0,
      stepMs: 34,
      frameCount: 7,
      velocityScreensPerSec: 2.2,
      verticalDriftRatio: 0.04,
      returnDelayMs: 100,
    });
    const events = feed(engine, all);
    const triggers = events.filter((e) => e.state === "TRIGGERED");

    expect(triggers).toHaveLength(1);
    expect(triggers[0].type).toBe("SWIPE_RIGHT");

    // Attempt another swipe inside 800ms cooldown (at t + 500ms) -> blocked
    const t1 = triggers[0].timestamp;
    const midCdSwipe = generateSwipeSequence({
      direction: "right",
      startMs: t1 + 500,
      stepMs: 34,
      frameCount: 7,
      velocityScreensPerSec: 2.2,
    });
    expect(feed(engine, midCdSwipe).filter((e) => e.state === "TRIGGERED")).toHaveLength(0);

    // After 800ms cooldown + 250ms global lockout -> new swipe succeeds
    const afterCdSwipe = generateSwipeSequence({
      direction: "left",
      startMs: t1 + 1150,
      stepMs: 34,
      frameCount: 7,
      velocityScreensPerSec: 2.2,
    });
    const afterTriggers = feed(engine, afterCdSwipe).filter((e) => e.state === "TRIGGERED");
    expect(afterTriggers).toHaveLength(1);
    expect(afterTriggers[0].type).toBe("SWIPE_LEFT");
  });

  it("rejects swipe started in the typing zone (wrist.y > 0.75)", () => {
    const engine = createGestureEngine();
    const frames = generateSwipeSequence({
      direction: "right",
      pose: "open_palm",
      startMs: 0,
      stepMs: 34,
      frameCount: 7,
      velocityScreensPerSec: 2.2,
      verticalDriftRatio: 0.02,
      startY: 0.82,
    });
    const events = feed(engine, frames);
    expect(events.filter((e) => e.state === "TRIGGERED")).toHaveLength(0);
  });
});
