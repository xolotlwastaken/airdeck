import { describe, expect, it } from "vitest";
import {
  classifyPose,
  getFingerStates,
  getHandSize,
  getPinchRatio,
  isInMouthZone,
  isPalmFacingCamera,
  POSE_THRESHOLDS,
} from "./poseClassifier";
import {
  makeEdgeOnOpenPalm,
  makeFist,
  makeOpenPalm,
  makePeace,
  makePinch,
  makeShush,
} from "./testHelpers";

describe("poseClassifier", () => {
  it("exposes frozen thresholds from STATE_MACHINE.md", () => {
    expect(POSE_THRESHOLDS.fingerExtensionRatio).toBe(1.15);
    expect(POSE_THRESHOLDS.thumbExtensionRatio).toBe(1.1);
    expect(POSE_THRESHOLDS.pinchEnterRatio).toBe(0.28);
    expect(POSE_THRESHOLDS.pinchExitRatio).toBe(0.40);
    expect(POSE_THRESHOLDS.mouthZoneDistance).toBe(0.12);
  });

  it("detects OPEN_PALM when all 5 fingers are extended and palm faces camera", () => {
    const lm = makeOpenPalm();
    const fingers = getFingerStates(lm);
    expect(fingers).toEqual({
      thumb: true,
      index: true,
      middle: true,
      ring: true,
      pinky: true,
    });
    expect(isPalmFacingCamera(lm)).toBe(true);
    expect(classifyPose(lm)).toBe("OPEN_PALM");
  });

  it("rejects OPEN_PALM when palm is turned edge-on to camera", () => {
    const lm = makeEdgeOnOpenPalm();
    expect(isPalmFacingCamera(lm)).toBe(false);
    expect(classifyPose(lm)).toBeNull();
  });

  it("detects FIST when 0 fingers are extended", () => {
    const lm = makeFist();
    const fingers = getFingerStates(lm);
    expect(fingers).toEqual({
      thumb: false,
      index: false,
      middle: false,
      ring: false,
      pinky: false,
    });
    expect(classifyPose(lm)).toBe("FIST");
  });

  it("does not misclassify a tight FIST as PINCH even if thumb and index tips are near each other", () => {
    const lm = makeFist().map((p) => ({ ...p }));
    // Put thumb tip close to curled index tip
    lm[4] = { x: lm[8].x + 0.01, y: lm[8].y, z: 0 };
    expect(getPinchRatio(lm)).toBeLessThan(0.28);
    expect(classifyPose(lm)).toBe("FIST");
  });

  it("detects PEACE when index and middle are extended and ring and pinky are curled", () => {
    const lm = makePeace();
    const fingers = getFingerStates(lm);
    expect(fingers.index).toBe(true);
    expect(fingers.middle).toBe(true);
    expect(fingers.ring).toBe(false);
    expect(fingers.pinky).toBe(false);
    expect(classifyPose(lm)).toBe("PEACE");
  });

  it("detects PINCH with hysteresis: enter < 0.28, exit > 0.40", () => {
    const tightPinch = makePinch({ pinchRatio: 0.24 });
    const midPinch = makePinch({ pinchRatio: 0.34 });
    const widePinch = makePinch({ pinchRatio: 0.42 });

    expect(getHandSize(tightPinch)).toBeCloseTo(0.2, 5);
    expect(getPinchRatio(tightPinch)).toBeCloseTo(0.24, 2);
    expect(classifyPose(tightPinch, { pinchActive: false })).toBe("PINCH");

    // In hysteresis band (0.28..0.40): does NOT enter from inactive, DOES stay when active
    expect(classifyPose(midPinch, { pinchActive: false })).not.toBe("PINCH");
    expect(classifyPose(midPinch, { pinchActive: true })).toBe("PINCH");

    // Above 0.40: exits pinch even when previously active
    expect(classifyPose(widePinch, { pinchActive: true })).not.toBe("PINCH");
  });

  it("detects SHUSH when only index is extended and index tip is within 0.12 of mouth zone", () => {
    const inBand = makeShush({ wristX: 0.55, wristY: 0.60 }); // tip at (0.47, 0.22) -> inside band
    expect(isInMouthZone(inBand[8])).toBe(true);
    expect(classifyPose(inBand)).toBe("SHUSH");

    // Tip slightly below band: y = 0.42 (0.07 from y=0.35, <= 0.12)
    const nearBand = makeShush({ wristX: 0.55, wristY: 0.80 }); // tip y = 0.42
    expect(isInMouthZone(nearBand[8])).toBe(true);
    expect(classifyPose(nearBand)).toBe("SHUSH");

    // Tip far away from mouth zone: x = 0.10 (0.20 outside x=0.30 > 0.12)
    const farSide = makeShush({ wristX: 0.18, wristY: 0.60 }); // tip x = 0.10
    expect(isInMouthZone(farSide[8])).toBe(false);
    expect(classifyPose(farSide)).toBeNull();
  });

  it("enforces exact 1.15 finger extension ratio boundary", () => {
    const lm = makeFist().map((p) => ({ ...p }));
    // Wrist is (0.5, 0.65). Place index PIP (6) at distance 0.20 from wrist
    lm[6] = { x: 0.5, y: 0.45, z: 0 };
    // Ratio 1.14 -> NOT extended
    lm[8] = { x: 0.5, y: 0.65 - 0.20 * 1.14, z: 0 };
    expect(getFingerStates(lm).index).toBe(false);
    // Ratio 1.16 -> extended
    lm[8] = { x: 0.5, y: 0.65 - 0.20 * 1.16, z: 0 };
    expect(getFingerStates(lm).index).toBe(true);
  });

  it("enforces exact 1.10 thumb extension ratio boundary", () => {
    const lm = makeFist().map((p) => ({ ...p }));
    // Pinky MCP (17) at (0.61, 0.49). Place thumb IP (3) at dist 0.20 from 17
    const p17 = lm[17];
    lm[3] = { x: p17.x - 0.20, y: p17.y, z: 0 };
    // Ratio 1.09 -> NOT extended
    lm[4] = { x: p17.x - 0.20 * 1.09, y: p17.y, z: 0 };
    expect(getFingerStates(lm).thumb).toBe(false);
    // Ratio 1.11 -> extended
    lm[4] = { x: p17.x - 0.20 * 1.11, y: p17.y, z: 0 };
    expect(getFingerStates(lm).thumb).toBe(true);
  });
});
