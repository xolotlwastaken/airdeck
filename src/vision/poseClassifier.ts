import type { Landmarks21, Point3 } from "../contracts/gestures";

export type RawPose = "OPEN_PALM" | "FIST" | "PEACE" | "PINCH" | "SHUSH";

export interface FingerStates {
  thumb: boolean;
  index: boolean;
  middle: boolean;
  ring: boolean;
  pinky: boolean;
}

export interface ClassifyPoseOptions {
  /** Set true while already tracking a PINCH gesture to apply exit hysteresis (> 0.40). */
  pinchActive?: boolean;
}

/** Frozen pose thresholds from docs/STATE_MACHINE.md. */
export const POSE_THRESHOLDS = Object.freeze({
  fingerExtensionRatio: 1.15,
  thumbExtensionRatio: 1.1,
  pinchEnterRatio: 0.28,
  pinchExitRatio: 0.40,
  mouthZoneDistance: 0.12,
  mouthZoneMinX: 0.3,
  mouthZoneMaxX: 0.7,
  mouthZoneMinY: 0.0,
  mouthZoneMaxY: 0.35,
  palmMinNormalZRatio: 0.45,
  palmMin2DWidthRatio: 0.25,
});

export function dist2D(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Hand scale defined by STATE_MACHINE.md: distance from wrist (0) to middle MCP (9). */
export function getHandSize(landmarks: Landmarks21): number {
  return dist2D(landmarks[0], landmarks[9]);
}

/** Pinch ratio defined by STATE_MACHINE.md: dist(4, 8) / handSize(0 -> 9). */
export function getPinchRatio(landmarks: Landmarks21): number {
  const size = getHandSize(landmarks);
  if (size <= 1e-6) return Number.POSITIVE_INFINITY;
  return dist2D(landmarks[4], landmarks[8]) / size;
}

/** Midpoint between thumb tip (4) and index tip (8). */
export function getPinchMidpoint(landmarks: Landmarks21): Point3 {
  const t = landmarks[4];
  const i = landmarks[8];
  return {
    x: (t.x + i.x) / 2,
    y: (t.y + i.y) / 2,
    z: (t.z + i.z) / 2,
  };
}

/**
 * Per-finger extension states from STATE_MACHINE.md:
 * - Index(8/6), Middle(12/10), Ring(16/14), Pinky(20/18): dist(tip, wrist) / dist(pip, wrist) > 1.15
 * - Thumb: dist(tip=4, pinkyMCP=17) > dist(ip=3, pinkyMCP=17) * 1.1
 */
export function getFingerStates(landmarks: Landmarks21): FingerStates {
  const wrist = landmarks[0];
  const pinkyMcp = landmarks[17];

  const isExtended = (tipIdx: number, pipIdx: number): boolean => {
    const pipDist = dist2D(landmarks[pipIdx], wrist);
    if (pipDist <= 1e-6) return false;
    return dist2D(landmarks[tipIdx], wrist) > pipDist * POSE_THRESHOLDS.fingerExtensionRatio;
  };

  const thumbIpDist = dist2D(landmarks[3], pinkyMcp);
  const thumb =
    thumbIpDist > 1e-6 &&
    dist2D(landmarks[4], pinkyMcp) > thumbIpDist * POSE_THRESHOLDS.thumbExtensionRatio;

  return {
    thumb,
    index: isExtended(8, 6),
    middle: isExtended(12, 10),
    ring: isExtended(16, 14),
    pinky: isExtended(20, 18),
  };
}

/**
 * Checks whether the palm plane (wrist 0, index MCP 5, pinky MCP 17) is oriented
 * toward the camera rather than edge-on. Works for both 3D MediaPipe landmarks
 * and flat 2D synthetic test landmarks (where z === 0).
 */
export function isPalmFacingCamera(landmarks: Landmarks21): boolean {
  const p0 = landmarks[0];
  const p5 = landmarks[5];
  const p17 = landmarks[17];

  const handSize = getHandSize(landmarks);
  if (handSize <= 1e-6) return false;

  // Reject edge-on palms whose projected 2D width collapses
  const width2D = dist2D(p5, p17);
  if (width2D / handSize < POSE_THRESHOLDS.palmMin2DWidthRatio) {
    return false;
  }

  // Compute 3D plane normal via cross product (p5 - p0) x (p17 - p0)
  const v1x = p5.x - p0.x;
  const v1y = p5.y - p0.y;
  const v1z = p5.z - p0.z;
  const v2x = p17.x - p0.x;
  const v2y = p17.y - p0.y;
  const v2z = p17.z - p0.z;

  const nx = v1y * v2z - v1z * v2y;
  const ny = v1z * v2x - v1x * v2z;
  const nz = v1x * v2y - v1y * v2x;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen <= 1e-6) return false;

  return Math.abs(nz) / nLen >= POSE_THRESHOLDS.palmMinNormalZRatio;
}

/**
 * Checks whether index tip (8) is within 0.12 of the top-center mouth zone
 * rectangle (y < 0.35, 0.3 < x < 0.7).
 */
export function isInMouthZone(point: Point3): boolean {
  const dx =
    point.x < POSE_THRESHOLDS.mouthZoneMinX
      ? POSE_THRESHOLDS.mouthZoneMinX - point.x
      : point.x > POSE_THRESHOLDS.mouthZoneMaxX
        ? point.x - POSE_THRESHOLDS.mouthZoneMaxX
        : 0;

  const dy =
    point.y < POSE_THRESHOLDS.mouthZoneMinY
      ? POSE_THRESHOLDS.mouthZoneMinY - point.y
      : point.y > POSE_THRESHOLDS.mouthZoneMaxY
        ? point.y - POSE_THRESHOLDS.mouthZoneMaxY
        : 0;

  return Math.hypot(dx, dy) <= POSE_THRESHOLDS.mouthZoneDistance;
}

/**
 * Classifies a single frame's 21 hand landmarks into a geometric RawPose.
 * Velocity-based constraints (e.g., OPEN_PALM < 0.25 hand-widths/s vs swipe)
 * are enforced in GestureStateMachine so fast OPEN_PALM/PEACE swipes work cleanly.
 */
export function classifyPose(
  landmarks: Landmarks21,
  options: ClassifyPoseOptions = {},
): RawPose | null {
  if (landmarks.length !== 21) return null;

  const fingers = getFingerStates(landmarks);
  const extendedCount =
    (fingers.thumb ? 1 : 0) +
    (fingers.index ? 1 : 0) +
    (fingers.middle ? 1 : 0) +
    (fingers.ring ? 1 : 0) +
    (fingers.pinky ? 1 : 0);

  const pinchRatio = getPinchRatio(landmarks);
  const pinchActive = options.pinchActive === true;

  // Hysteresis for active pinch: stay in PINCH until ratio exceeds 0.40
  if (pinchActive && pinchRatio <= POSE_THRESHOLDS.pinchExitRatio) {
    return "PINCH";
  }

  // Enter PINCH when thumb & index tips are close (< 0.28), guarding against a tight FIST
  // where all 5 fingers are tightly curled into the palm.
  if (pinchRatio < POSE_THRESHOLDS.pinchEnterRatio) {
    const wrist = landmarks[0];
    const indexTipDist = dist2D(landmarks[8], wrist);
    const indexPipDist = dist2D(landmarks[6], wrist);
    const notTightFist = extendedCount > 0 || indexTipDist > indexPipDist * 1.05;
    if (notTightFist) {
      return "PINCH";
    }
  }

  // OPEN_PALM: all 5 fingers extended, palm facing camera
  if (
    fingers.thumb &&
    fingers.index &&
    fingers.middle &&
    fingers.ring &&
    fingers.pinky &&
    isPalmFacingCamera(landmarks)
  ) {
    return "OPEN_PALM";
  }

  // FIST: 0 fingers extended
  if (extendedCount === 0) {
    return "FIST";
  }

  // PEACE: index + middle extended, ring + pinky curled
  if (fingers.index && fingers.middle && !fingers.ring && !fingers.pinky) {
    return "PEACE";
  }

  // SHUSH: index extended, others curled, index tip within 0.12 of mouth zone
  if (
    fingers.index &&
    !fingers.thumb &&
    !fingers.middle &&
    !fingers.ring &&
    !fingers.pinky &&
    isInMouthZone(landmarks[8])
  ) {
    return "SHUSH";
  }

  return null;
}
