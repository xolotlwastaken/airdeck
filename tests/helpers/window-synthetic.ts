import type { Landmarks21, Point3 } from "../../src/contracts/gestures";

export type WindowPose =
  | "THREE_FINGERS"
  | "THUMB_UP"
  | "FIST"
  | "PINCH"
  | "TWO_FINGERS"
  | "PEACE"
  | "OPEN_PALM"
  | "NEUTRAL";

export interface WindowFrame {
  landmarks: Landmarks21 | null;
  nowMs: number;
}

export interface WindowPoseOptions {
  pose: WindowPose;
  /** Mirrored normalized X for hand anchor landmark[9] (middle MCP), default 0.5 */
  x?: number;
  /** Normalized Y for hand anchor landmark[9] (middle MCP), default 0.45 */
  y?: number;
  /** Optional explicit wrist Y (landmark[0].y); shifts the hand vertically if y is omitted */
  wristY?: number;
  /** Scale factor (1.0 -> handSize 0->9 = 0.16; default 0.625 -> handSize = 0.10) */
  scale?: number;
  /** Desired dist2D(4, 8) / handSize(0->9) for PINCH (default 0.15; enter < 0.28, exit > 0.40) */
  pinchRatio?: number;
  /** Optional per-finger tip-to-wrist / pip-to-wrist ratio overrides (e.g. 1.04 for "unknown" band) */
  fingerRatios?: Partial<Record<"index" | "middle" | "ring" | "pinky", number>>;
  /** For TWO_FINGERS: "apart" (V-shape, default) or "together" (parallel fingers touching) */
  fingerSpread?: "apart" | "together";
  /** Override thumb extension state (e.g. to verify thumb is ignored for TWO_FINGERS) */
  thumbExtended?: boolean;
}

export interface WindowSequenceOptions extends WindowPoseOptions {
  startMs?: number;
  durationMs: number;
  /** Frame interval in ms (default 34ms) */
  stepMs?: number;
}

export interface WindowMoveOptions {
  pose: WindowPose;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  startMs?: number;
  durationMs: number;
  stepMs?: number;
  scale?: number;
  pinchRatio?: number;
  fingerRatios?: Partial<Record<"index" | "middle" | "ring" | "pinky", number>>;
  fingerSpread?: "apart" | "together";
  thumbExtended?: boolean;
}

export interface WindowSwipeOptions {
  direction: "up" | "down";
  pose?: "OPEN_PALM" | "PEACE";
  startMs?: number;
  stepMs?: number;
  frameCount?: number;
  /** Vertical speed in screens/s (threshold > 1.4) */
  velocityScreensPerSec?: number;
  /** Horizontal drift divided by |vertical displacement| */
  horizontalDriftRatio?: number;
  startX?: number;
  startY?: number;
  scale?: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function dist2D(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Build a 21-landmark hand anchored at landmark[9] (middle MCP) = (x, y).
 * All coordinates are mirrored normalized 0..1 matching pipeline output.
 */
export function createWindowLandmarks(opts: WindowPoseOptions): Landmarks21 {
  const s = opts.scale ?? 0.625; // handSize(0->9) = 0.16 * 0.625 = 0.10
  const handSizeRef = 0.16 * s;

  const anchorX = opts.x ?? 0.5;
  const anchorY =
    opts.y !== undefined
      ? opts.y
      : opts.wristY !== undefined
        ? opts.wristY - handSizeRef
        : 0.45;

  const wristY = opts.wristY !== undefined ? opts.wristY : anchorY + handSizeRef;

  // Offset helper relative to middle MCP (landmark 9) at (anchorX, anchorY)
  const p = (dx: number, dy: number, dz = 0): Point3 => ({
    x: clamp01(anchorX + dx * s),
    y: clamp01(anchorY + dy * s),
    z: dz * s,
  });

  const wrist: Point3 = { x: clamp01(anchorX), y: clamp01(wristY), z: 0 };
  const indexMcp = p(-0.045, 0.015, 0);
  const middleMcp: Point3 = { x: clamp01(anchorX), y: clamp01(anchorY), z: 0 };
  const ringMcp = p(0.042, 0.012, 0);
  const pinkyMcp = p(0.078, 0.035, 0);

  const buildFinger = (
    mcp: Point3,
    xBase: number,
    yMcpRel: number,
    extended: boolean,
    lenScale: number,
    targetRatio?: number,
  ): [Point3, Point3, Point3, Point3] => {
    if (targetRatio !== undefined) {
      const pip = p(xBase * 1.05, yMcpRel - 0.068 * lenScale, 0);
      const dx = pip.x - wrist.x;
      const dy = pip.y - wrist.y;
      const pipDist = Math.hypot(dx, dy) || 1e-6;
      const ux = dx / pipDist;
      const uy = dy / pipDist;
      const tipDist = pipDist * targetRatio;
      const dipDist = pipDist + (tipDist - pipDist) * 0.55;
      return [
        mcp,
        pip,
        { x: clamp01(wrist.x + ux * dipDist), y: clamp01(wrist.y + uy * dipDist), z: 0 },
        { x: clamp01(wrist.x + ux * tipDist), y: clamp01(wrist.y + uy * tipDist), z: 0 },
      ];
    }
    if (extended) {
      return [
        mcp,
        p(xBase * 1.05, yMcpRel - 0.068 * lenScale, 0),
        p(xBase * 1.1, yMcpRel - 0.118 * lenScale, 0),
        p(xBase * 1.14, yMcpRel - 0.165 * lenScale, 0),
      ];
    }
    // Curled inward toward wrist/palm so tipDist < pipDist * 1.0
    return [
      mcp,
      p(xBase * 0.95, yMcpRel - 0.035 * lenScale, 0),
      p(xBase * 0.78, yMcpRel + 0.025 * lenScale, 0),
      p(xBase * 0.65, yMcpRel + 0.065 * lenScale, 0),
    ];
  };

  let thumbExt = false;
  let indexExt = false;
  let middleExt = false;
  let ringExt = false;
  let pinkyExt = false;

  switch (opts.pose) {
    case "OPEN_PALM":
      thumbExt = true;
      indexExt = true;
      middleExt = true;
      ringExt = true;
      pinkyExt = true;
      break;
    case "FIST":
      break;
    case "THREE_FINGERS":
      indexExt = true;
      middleExt = true;
      ringExt = true;
      break;
    case "TWO_FINGERS":
    case "PEACE":
      indexExt = true;
      middleExt = true;
      break;
    case "THUMB_UP":
      thumbExt = true;
      break;
    case "PINCH":
      middleExt = true;
      ringExt = true;
      pinkyExt = true;
      break;
    case "NEUTRAL":
      ringExt = true;
      pinkyExt = true;
      break;
  }

  const together =
    (opts.pose === "TWO_FINGERS" || opts.pose === "PEACE") &&
    opts.fingerSpread === "together";
  const index = buildFinger(
    indexMcp,
    together ? -0.022 : -0.045,
    0.015,
    indexExt,
    1.0,
    opts.fingerRatios?.index,
  );
  const middle = buildFinger(
    middleMcp,
    together ? -0.006 : 0.0,
    0.0,
    middleExt,
    1.08,
    opts.fingerRatios?.middle,
  );
  const ring = buildFinger(ringMcp, 0.042, 0.012, ringExt, 1.0, opts.fingerRatios?.ring);
  const pinky = buildFinger(pinkyMcp, 0.078, 0.035, pinkyExt, 0.85, opts.fingerRatios?.pinky);

  let thumbCmc = p(-0.042, 0.125, 0);
  let thumbMcp = p(-0.075, 0.082, 0);
  let thumbIp = p(-0.095, 0.045, 0);
  let thumbTip = p(-0.12, 0.01, 0);

  if (opts.pose === "OPEN_PALM" || opts.thumbExtended === true) {
    thumbIp = p(-0.108, 0.042, 0);
    thumbTip = p(-0.155, 0.005, 0);
  } else if (opts.pose === "THUMB_UP") {
    // Thumb extended upward: tip.y < ip.y < mcp.y by > 0.04 * handSize
    thumbCmc = p(-0.045, 0.10, 0);
    thumbMcp = p(-0.075, 0.02, 0);
    thumbIp = p(-0.085, -0.06, 0);
    thumbTip = p(-0.09, -0.14, 0);
  } else if (opts.pose === "PINCH") {
    // Position thumb tip relative to index tip at exact pinchRatio
    const ratio = opts.pinchRatio ?? 0.15;
    const hSize = dist2D(wrist, middleMcp);
    const targetDist = ratio * hSize;
    // Slightly extend index so notTightFist is always true even if other fingers curled
    index[1] = p(-0.048, -0.045, 0);
    index[2] = p(-0.045, -0.082, 0);
    index[3] = p(-0.042, -0.115, 0);
    thumbCmc = p(-0.042, 0.11, 0);
    thumbMcp = p(-0.065, 0.05, 0);
    thumbIp = p(-0.062, -0.02, 0);
    const thumbX =
      index[3].x - targetDist >= 0 ? index[3].x - targetDist : index[3].x + targetDist;
    thumbTip = {
      x: clamp01(thumbX),
      y: index[3].y,
      z: 0,
    };
  } else {
    // Curled thumb across palm toward pinky MCP so dist(4,17) <= dist(3,17) * 1.1
    // and far enough from index tip so pinchRatio >= 0.45
    thumbCmc = p(-0.04, 0.125, 0);
    thumbMcp = p(-0.045, 0.085, 0);
    thumbIp = p(-0.015, 0.065, 0);
    thumbTip = p(0.025, 0.06, 0);
  }

  return [
    wrist,
    thumbCmc,
    thumbMcp,
    thumbIp,
    thumbTip,
    ...index,
    ...middle,
    ...ring,
    ...pinky,
  ];
}

/** Generate a sequence holding a static pose at (x, y) for durationMs. */
export function generatePoseSequence(opts: WindowSequenceOptions): WindowFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const frames: WindowFrame[] = [];
  for (let t = 0; t <= opts.durationMs; t += stepMs) {
    frames.push({
      landmarks: createWindowLandmarks(opts),
      nowMs: startMs + t,
    });
  }
  return frames;
}

/** Generate a sequence moving linearly from (startX, startY) to (endX, endY). */
export function generateMoveSequence(opts: WindowMoveOptions): WindowFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const frames: WindowFrame[] = [];
  const total = Math.max(stepMs, opts.durationMs);
  for (let t = 0; t <= opts.durationMs; t += stepMs) {
    const frac = Math.min(1, t / total);
    frames.push({
      landmarks: createWindowLandmarks({
        pose: opts.pose,
        x: opts.startX + (opts.endX - opts.startX) * frac,
        y: opts.startY + (opts.endY - opts.startY) * frac,
        scale: opts.scale,
        pinchRatio: opts.pinchRatio,
        fingerRatios: opts.fingerRatios,
        fingerSpread: opts.fingerSpread,
        thumbExtended: opts.thumbExtended,
      }),
      nowMs: startMs + t,
    });
  }
  return frames;
}

/** Generate a vertical swipe sequence (up or down) for Mission Control. */
export function generateVerticalSwipeSequence(opts: WindowSwipeOptions): WindowFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const frameCount = opts.frameCount ?? 8;
  const velocity = opts.velocityScreensPerSec ?? 2.0;
  const driftRatio = opts.horizontalDriftRatio ?? 0.05;
  const startX = opts.startX ?? 0.5;
  const startY = opts.startY ?? (opts.direction === "up" ? 0.65 : 0.25);
  const sign = opts.direction === "up" ? -1 : 1;
  const pose = opts.pose ?? "OPEN_PALM";

  const frames: WindowFrame[] = [];
  for (let i = 0; i < frameCount; i++) {
    const dtSec = (i * stepMs) / 1000;
    const dy = sign * velocity * dtSec;
    const dx = Math.abs(dy) * driftRatio;
    frames.push({
      landmarks: createWindowLandmarks({
        pose,
        x: clamp01(startX + dx),
        y: clamp01(startY + dy),
        scale: opts.scale,
      }),
      nowMs: startMs + i * stepMs,
    });
  }
  return frames;
}

/** Generate a hand-loss gap (landmarks: null) for durationMs. */
export function generateHandLossGap(opts: {
  startMs: number;
  durationMs: number;
  stepMs?: number;
}): WindowFrame[] {
  const stepMs = opts.stepMs ?? 34;
  const frames: WindowFrame[] = [];
  for (let t = 0; t <= opts.durationMs; t += stepMs) {
    frames.push({
      landmarks: null,
      nowMs: opts.startMs + t,
    });
  }
  return frames;
}

export interface BellSwipeOptions {
  pose: WindowPose;
  startX: number;
  startY?: number;
  dx: number;
  dy?: number;
  startMs?: number;
  durationMs: number;
  stepMs?: number;
  /** Velocity profile exponent p in sin^p(pi*t/T) (even integer >= 2, default 2). */
  sharpness?: number;
  fingerSpread?: "apart" | "together";
  thumbExtended?: boolean;
}

/**
 * Generate a smooth bell-shaped swipe from (startX, startY) by (dx, dy) over durationMs.
 * Velocity follows sin^sharpness(pi * t / durationMs), so start/end speeds are 0.
 */
export function generateBellSwipeSequence(opts: BellSwipeOptions): WindowFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const startY = opts.startY ?? 0.45;
  const dy = opts.dy ?? 0;
  const p = opts.sharpness ?? 2;
  const nSteps = Math.max(1, Math.round(opts.durationMs / stepMs));

  // Sample unnormalized weights w_i = sin^p(pi * (i + 0.5) / nSteps) and integrate
  const weights: number[] = [];
  let sum = 0;
  for (let i = 0; i < nSteps; i++) {
    const u = (i + 0.5) / nSteps;
    const w = Math.pow(Math.sin(Math.PI * u), p);
    weights.push(w);
    sum += w;
  }

  const frames: WindowFrame[] = [];
  let cum = 0;
  for (let i = 0; i <= nSteps; i++) {
    const frac = sum > 0 ? cum / sum : i / nSteps;
    frames.push({
      landmarks: createWindowLandmarks({
        pose: opts.pose,
        x: clamp01(opts.startX + opts.dx * frac),
        y: clamp01(startY + dy * frac),
        fingerSpread: opts.fingerSpread,
        thumbExtended: opts.thumbExtended,
      }),
      nowMs: startMs + i * stepMs,
    });
    if (i < nSteps) {
      cum += weights[i];
    }
  }
  return frames;
}
