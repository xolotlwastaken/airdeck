import { describe, expect, it } from "vitest";
import {
  addJitter,
  createFistFrame,
  createOpenPalmFrame,
  createPeaceFrame,
  createPinchFrame,
  createShushFrame,
  createTypingZoneFrame,
  distance2D,
  distance3D,
  generateHoldSequence,
  generatePeaceScrollSequence,
  generatePinchDragSequence,
  generateSwipeSequence,
  generateSwipeWithReturnSequence,
  generateTalkingSequence,
  generateWavingSequence,
  handSize,
  isFingerExtended,
  isThumbExtended,
} from "./synthetic";

describe("synthetic 21-landmark generators", () => {
  it("generates an open palm with all 5 fingers extended and normalized coordinates", () => {
    const lm = createOpenPalmFrame();
    expect(lm).toHaveLength(21);
    for (const p of lm) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(1);
    }
    expect(isThumbExtended(lm)).toBe(true);
    expect(isFingerExtended(lm, 8, 6)).toBe(true);
    expect(isFingerExtended(lm, 12, 10)).toBe(true);
    expect(isFingerExtended(lm, 16, 14)).toBe(true);
    expect(isFingerExtended(lm, 20, 18)).toBe(true);
    // Wrist above typing zone (y <= 0.75)
    expect(lm[0].y).toBeLessThan(0.75);
  });

  it("generates a fist with 0 fingers extended", () => {
    const lm = createFistFrame();
    expect(lm).toHaveLength(21);
    expect(isThumbExtended(lm)).toBe(false);
    expect(isFingerExtended(lm, 8, 6)).toBe(false);
    expect(isFingerExtended(lm, 12, 10)).toBe(false);
    expect(isFingerExtended(lm, 16, 14)).toBe(false);
    expect(isFingerExtended(lm, 20, 18)).toBe(false);
    expect(lm[0].y).toBeLessThan(0.75);
  });

  it("generates a peace sign with index and middle extended and ring/pinky curled", () => {
    const lm = createPeaceFrame();
    expect(lm).toHaveLength(21);
    expect(isFingerExtended(lm, 8, 6)).toBe(true);
    expect(isFingerExtended(lm, 12, 10)).toBe(true);
    expect(isFingerExtended(lm, 16, 14)).toBe(false);
    expect(isFingerExtended(lm, 20, 18)).toBe(false);
    expect(lm[0].y).toBeLessThan(0.75);
  });

  it("generates a pinch frame with controllable normalized thumb-index ratio", () => {
    const tight = createPinchFrame({ pinchRatio: 0.15 });
    const release = createPinchFrame({ pinchRatio: 0.55 });

    const tightRatio = distance3D(tight[4], tight[8]) / handSize(tight);
    const releaseRatio = distance3D(release[4], release[8]) / handSize(release);

    expect(tightRatio).toBeCloseTo(0.15, 2);
    expect(tightRatio).toBeLessThan(0.28);
    expect(releaseRatio).toBeCloseTo(0.55, 2);
    expect(releaseRatio).toBeGreaterThan(0.40);
  });

  it("generates a shush pose with index extended near the mouth zone and others curled", () => {
    const lm = createShushFrame();
    expect(lm).toHaveLength(21);
    expect(isFingerExtended(lm, 8, 6)).toBe(true);
    expect(isFingerExtended(lm, 12, 10)).toBe(false);
    expect(isFingerExtended(lm, 16, 14)).toBe(false);
    expect(isFingerExtended(lm, 20, 18)).toBe(false);
    // Mouth zone: top-center band y < 0.35, 0.3 < x < 0.7
    expect(lm[8].y).toBeLessThan(0.35);
    expect(lm[8].x).toBeGreaterThan(0.3);
    expect(lm[8].x).toBeLessThan(0.7);
  });

  it("generates a typing-zone hand with wrist y > 0.75", () => {
    const lm = createTypingZoneFrame("open_palm");
    expect(lm).toHaveLength(21);
    expect(lm[0].y).toBeGreaterThan(0.75);
    expect(isFingerExtended(lm, 8, 6)).toBe(true);
  });

  it("generates swipe sequences with target velocity, net displacement, and controlled drift", () => {
    const frames = generateSwipeSequence({
      direction: "right",
      startMs: 1000,
      stepMs: 34,
      frameCount: 8,
      velocityScreensPerSec: 2.2,
      verticalDriftRatio: 0.05,
    });
    expect(frames).toHaveLength(8);
    const first = frames[0];
    const last = frames[frames.length - 1];
    expect(first.landmarks).not.toBeNull();
    expect(last.landmarks).not.toBeNull();
    const dx = last.landmarks![0].x - first.landmarks![0].x;
    const dy = Math.abs(last.landmarks![0].y - first.landmarks![0].y);
    const dtSec = (last.nowMs - first.nowMs) / 1000;
    expect(dx).toBeGreaterThan(0.25);
    expect(dx / dtSec).toBeCloseTo(2.2, 1);
    expect(dy / Math.abs(dx)).toBeLessThan(0.4);
  });

  it("generates deterministic jitter and hold/waving/talking/pinch-drag sequences", () => {
    const base = createOpenPalmFrame();
    const j1 = addJitter(base, { amplitude: 0.01, seed: 42 });
    const j2 = addJitter(base, { amplitude: 0.01, seed: 42 });
    expect(j1).toEqual(j2);
    expect(distance2D(base[8], j1[8])).toBeGreaterThan(0);

    const hold = generateHoldSequence(() => createOpenPalmFrame(), {
      startMs: 0,
      durationMs: 400,
      stepMs: 34,
    });
    expect(hold.length).toBeGreaterThanOrEqual(12);
    expect(hold[hold.length - 1].nowMs).toBeGreaterThanOrEqual(400);

    const wave = generateWavingSequence({ startMs: 0, durationMs: 1000, stepMs: 34 });
    expect(wave.length).toBeGreaterThan(20);

    const talk = generateTalkingSequence({ startMs: 0, durationMs: 1500, stepMs: 34 });
    expect(talk.length).toBeGreaterThan(30);

    const drag = generatePinchDragSequence({
      startMs: 0,
      dwellMs: 500,
      dragMs: 500,
      startY: 0.6,
      endY: 0.3,
      stepMs: 34,
    });
    expect(drag.length).toBeGreaterThan(20);

    const scroll = generatePeaceScrollSequence({
      startMs: 0,
      dwellMs: 300,
      dragMs: 400,
      startY: 0.55,
      endY: 0.35,
      stepMs: 34,
    });
    expect(scroll.length).toBeGreaterThan(18);
    expect(isFingerExtended(scroll[0].landmarks!, 8, 6)).toBe(true);
    expect(isFingerExtended(scroll[0].landmarks!, 12, 10)).toBe(true);
    expect(isFingerExtended(scroll[0].landmarks!, 16, 14)).toBe(false);

    const swipeReturn = generateSwipeWithReturnSequence({
      direction: "right",
      startMs: 0,
      returnDelayMs: 120,
    });
    expect(swipeReturn.forward.length).toBeGreaterThanOrEqual(6);
    expect(swipeReturn.returnStroke.length).toBeGreaterThanOrEqual(6);
    expect(swipeReturn.all.length).toBe(swipeReturn.forward.length + swipeReturn.returnStroke.length);
  });
});
