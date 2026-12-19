import { describe, expect, it } from "vitest";
import {
  classifyPose,
  getFingerStates,
  getHandSize,
  getPinchRatio,
  isPalmFacingCamera,
} from "../../src/vision/poseClassifier";
import {
  createWindowLandmarks,
  generateHandLossGap,
  generatePoseSequence,
  generateVerticalSwipeSequence,
} from "../helpers/window-synthetic";

describe("window-synthetic landmark generators", () => {
  it("anchors landmark[9] at requested (x, y)", () => {
    const lm = createWindowLandmarks({ pose: "PEACE", x: 0.32, y: 0.61 });
    expect(lm).toHaveLength(21);
    expect(lm[9].x).toBeCloseTo(0.32, 5);
    expect(lm[9].y).toBeCloseTo(0.61, 5);
  });

  it("generates THREE_FINGERS with index, middle, and ring extended and pinchRatio >= 0.40", () => {
    const lm = createWindowLandmarks({ pose: "THREE_FINGERS" });
    const f = getFingerStates(lm);
    expect(f).toEqual({
      thumb: false,
      index: true,
      middle: true,
      ring: true,
      pinky: false,
    });
    expect(getPinchRatio(lm)).toBeGreaterThanOrEqual(0.4);
  });

  it("supports fingerRatios override for exact tip/pip ratio testing", () => {
    const lm = createWindowLandmarks({ pose: "PEACE", fingerRatios: { ring: 1.04 } });
    const dist = (a: number, b: number) =>
      Math.hypot(lm[a].x - lm[b].x, lm[a].y - lm[b].y);
    const ringRatio = dist(16, 0) / dist(14, 0);
    expect(ringRatio).toBeCloseTo(1.04, 4);
  });

  it("generates THUMB_UP with thumb extended upward and other four curled", () => {
    const lm = createWindowLandmarks({ pose: "THUMB_UP" });
    const f = getFingerStates(lm);
    expect(f).toEqual({
      thumb: true,
      index: false,
      middle: false,
      ring: false,
      pinky: false,
    });
    const hSize = getHandSize(lm);
    expect(lm[2].y - lm[3].y).toBeGreaterThan(0.04 * hSize);
    expect(lm[3].y - lm[4].y).toBeGreaterThan(0.04 * hSize);
    expect(getPinchRatio(lm)).toBeGreaterThanOrEqual(0.4);
  });

  it("generates FIST, PEACE, OPEN_PALM, PINCH, and NEUTRAL accurately", () => {
    expect(classifyPose(createWindowLandmarks({ pose: "FIST" }))).toBe("FIST");
    expect(classifyPose(createWindowLandmarks({ pose: "PEACE" }))).toBe("PEACE");
    const open = createWindowLandmarks({ pose: "OPEN_PALM" });
    expect(isPalmFacingCamera(open)).toBe(true);
    expect(classifyPose(open)).toBe("OPEN_PALM");
    expect(classifyPose(createWindowLandmarks({ pose: "PINCH", pinchRatio: 0.15 }))).toBe("PINCH");
    expect(
      classifyPose(createWindowLandmarks({ pose: "PINCH", pinchRatio: 0.35 }), {
        pinchActive: true,
      }),
    ).toBe("PINCH");
    expect(
      classifyPose(createWindowLandmarks({ pose: "PINCH", pinchRatio: 0.48 }), {
        pinchActive: true,
      }),
    ).not.toBe("PINCH");
    expect(classifyPose(createWindowLandmarks({ pose: "NEUTRAL" }))).toBeNull();
  });

  it("generates TWO_FINGERS with fingers together or apart and optional extended thumb", () => {
    const apart = createWindowLandmarks({ pose: "TWO_FINGERS", fingerSpread: "apart" });
    const together = createWindowLandmarks({ pose: "TWO_FINGERS", fingerSpread: "together" });
    const fApart = getFingerStates(apart);
    const fTogether = getFingerStates(together);
    expect(fApart).toMatchObject({ index: true, middle: true, ring: false, pinky: false });
    expect(fTogether).toMatchObject({ index: true, middle: true, ring: false, pinky: false });
    const tipDistApart = Math.hypot(apart[8].x - apart[12].x, apart[8].y - apart[12].y);
    const tipDistTogether = Math.hypot(together[8].x - together[12].x, together[8].y - together[12].y);
    expect(tipDistTogether).toBeLessThan(tipDistApart);

    const withThumb = createWindowLandmarks({ pose: "TWO_FINGERS", thumbExtended: true });
    expect(getFingerStates(withThumb)).toMatchObject({
      thumb: true,
      index: true,
      middle: true,
      ring: false,
      pinky: false,
    });
  });

  it("respects wristY override for typing-zone guard testing", () => {
    const lm = createWindowLandmarks({ pose: "FIST", wristY: 0.89 });
    expect(lm[0].y).toBeCloseTo(0.89, 5);
  });

  it("generates swipe and hand-loss sequences", () => {
    const up = generateVerticalSwipeSequence({ direction: "up", frameCount: 6, stepMs: 34 });
    expect(up).toHaveLength(6);
    expect(up[5].landmarks![9].y).toBeLessThan(up[0].landmarks![9].y - 0.25);

    const gap = generateHandLossGap({ startMs: 100, durationMs: 200, stepMs: 50 });
    expect(gap.every((f) => f.landmarks === null)).toBe(true);

    const seq = generatePoseSequence({ pose: "PEACE", durationMs: 100, stepMs: 34 });
    expect(seq.length).toBeGreaterThanOrEqual(3);
  });
});
