import type { Landmarks21, Point3 } from "../../src/contracts/gestures";
import { createFistFrame, createPrng, type SyntheticFrame } from "./synthetic";

export interface PointerFrameOptions {
  /** Exact normalized X coordinate for index fingertip landmark[8] (default 0.5) */
  tipX?: number;
  /** Exact normalized Y coordinate for index fingertip landmark[8] (default 0.425) */
  tipY?: number;
  /** Desired dist2D(4, 8) / handSize(0 -> 9). Enter < 0.28, exit > 0.40 */
  pinchRatio?: number;
  /** Base finger pose when not pinching (default "pointing": index extended, others curled) */
  pose?: "pointing" | "open_palm";
  /** Hand scale factor (default 0.5 so tipY=0.60 keeps wristY=0.75 < 0.97) */
  scale?: number;
  /** Optional explicit wrist Y override (e.g. >= 0.97 to test low-hand guard) */
  wristY?: number;
}

export interface PointerHoverSequenceOptions {
  startX: number;
  startY: number;
  endX?: number;
  endY?: number;
  startMs?: number;
  durationMs: number;
  stepMs?: number;
  jitterAmplitude?: number;
  seed?: number;
}

export interface PointerClickSequenceOptions {
  tipX: number;
  tipY: number;
  startMs?: number;
  hoverMs?: number;
  pressMs: number;
  releaseMs?: number;
  stepMs?: number;
  /** Simulated fingertip drift during the 80ms leading into pinch enter */
  driftXOnPress?: number;
  driftYOnPress?: number;
}

export interface PointerDragSequenceOptions {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  startMs?: number;
  hoverMs?: number;
  holdBeforeDragMs?: number;
  dragMs: number;
  releaseMs?: number;
  stepMs?: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function dist2D(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Build a 21-landmark hand anchored so landmark[8] (index fingertip) is at exact (tipX, tipY).
 * Uses mirrored coordinates matching src/vision/pipeline.ts after extractMirroredLandmarks.
 */
export function createPointerFrame(opts: PointerFrameOptions = {}): Landmarks21 {
  const tipX = opts.tipX ?? 0.5;
  const tipY = opts.tipY ?? 0.425;
  const s = opts.scale ?? 0.5;
  const openPalm = opts.pose === "open_palm";

  // In this hand geometry, index tip(8) is at (-0.0513*s, -0.30175*s) relative to wrist(0).
  const wristX = clamp01(tipX + 0.0513 * s);
  const wristY = opts.wristY !== undefined ? clamp01(opts.wristY) : clamp01(tipY + 0.30175 * s);

  const p = (dx: number, dy: number, dz = 0): Point3 => ({
    x: clamp01(wristX + dx * s),
    y: clamp01(wristY + dy * s),
    z: dz * s,
  });

  const wrist = p(0, 0, 0);
  const indexMcp = p(-0.045, -0.145, 0);
  const middleMcp = p(0.0, -0.16, 0);
  const ringMcp = p(0.042, -0.148, 0);
  const pinkyMcp = p(0.078, -0.125, 0);

  const thumbCmc = p(-0.042, -0.035, 0);
  const thumbMcp = p(-0.075, -0.078, 0);
  const thumbIp = p(-0.108, -0.118, 0);
  const thumbTip = p(-0.142, -0.155, 0);

  const buildFinger = (
    mcp: Point3,
    xBase: number,
    yMcp: number,
    extended: boolean,
    lenScale: number,
  ): [Point3, Point3, Point3, Point3] => {
    if (extended) {
      return [
        mcp,
        p(xBase * 1.05, yMcp - 0.068 * lenScale, 0),
        p(xBase * 1.1, yMcp - 0.118 * lenScale, 0),
        p(xBase * 1.14, yMcp - 0.165 * lenScale, 0),
      ];
    }
    return [
      mcp,
      p(xBase * 0.95, yMcp - 0.045 * lenScale, 0),
      p(xBase * 0.78, yMcp + 0.005 * lenScale, 0),
      p(xBase * 0.65, yMcp + 0.042 * lenScale, 0),
    ];
  };

  const [iMcp, iPip, iDip] =
    opts.wristY !== undefined
      ? [
          { x: wrist.x + (tipX - wrist.x) * 0.45, y: wrist.y + (tipY - wrist.y) * 0.45, z: 0 },
          { x: wrist.x + (tipX - wrist.x) * 0.65, y: wrist.y + (tipY - wrist.y) * 0.65, z: 0 },
          { x: wrist.x + (tipX - wrist.x) * 0.85, y: wrist.y + (tipY - wrist.y) * 0.85, z: 0 },
        ]
      : buildFinger(indexMcp, -0.045, -0.145, true, 0.95);
  const iTip: Point3 = { x: tipX, y: tipY, z: 0 };

  const [mMcp, mPip, mDip, mTip] = buildFinger(middleMcp, 0.0, -0.16, openPalm, 1.05);
  const [rMcp, rPip, rDip, rTip] = buildFinger(ringMcp, 0.042, -0.148, openPalm, 0.97);
  const [pMcp, pPip, pDip, pTip] = buildFinger(pinkyMcp, 0.078, -0.125, openPalm, 0.8);

  const lm: Point3[] = [
    wrist,
    thumbCmc,
    thumbMcp,
    thumbIp,
    thumbTip,
    iMcp,
    iPip,
    iDip,
    iTip,
    mMcp,
    mPip,
    mDip,
    mTip,
    rMcp,
    rPip,
    rDip,
    rTip,
    pMcp,
    pPip,
    pDip,
    pTip,
  ];

  if (opts.pinchRatio !== undefined) {
    const hs = dist2D(lm[0], lm[9]);
    const gap = opts.pinchRatio * hs;
    // Place thumb tip(4) below index tip(8) so lm[8] remains exact at (tipX, tipY)
    const dirY = tipY + gap <= 1 ? 1 : -1;
    lm[4] = { x: tipX, y: clamp01(tipY + dirY * gap), z: 0 };
    lm[3] = { x: clamp01(tipX - 0.02 * s), y: clamp01(tipY + dirY * (gap + 0.03 * s)), z: 0 };
  }

  // The cursor anchors on the midpoint of thumb tip (4) and index tip (8): translate the whole
  // hand so that midpoint sits exactly on the requested (tipX, tipY).
  const adx = tipX - (lm[4].x + lm[8].x) / 2;
  const ady = tipY - (lm[4].y + lm[8].y) / 2;
  const shifted = lm.map((q) => ({ ...q, x: q.x + adx, y: q.y + ady }));
  if (opts.wristY !== undefined) {
    shifted[0] = { ...shifted[0], y: clamp01(opts.wristY) };
  }
  return shifted;
}

/** Build a fist frame (0 fingers extended) for pointer-mode ignore tests. */
export function createPointerFistFrame(opts: { wristX?: number; wristY?: number; scale?: number } = {}): Landmarks21 {
  return createFistFrame({
    wristX: opts.wristX ?? 0.5,
    wristY: opts.wristY ?? 0.58,
    scale: opts.scale ?? 0.5,
  });
}

/** Generate a sequence of hover/pointing frames, optionally with deterministic PRNG jitter. */
export function generatePointerHoverSequence(opts: PointerHoverSequenceOptions): SyntheticFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 33;
  const endX = opts.endX ?? opts.startX;
  const endY = opts.endY ?? opts.startY;
  const amp = opts.jitterAmplitude ?? 0;
  const rand = amp > 0 ? createPrng(opts.seed ?? 42) : null;

  const count = Math.max(1, Math.floor(opts.durationMs / stepMs) + 1);
  const frames: SyntheticFrame[] = [];

  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 1 : i / (count - 1);
    let tipX = opts.startX + (endX - opts.startX) * t;
    let tipY = opts.startY + (endY - opts.startY) * t;
    if (rand) {
      tipX = clamp01(tipX + (rand() * 2 - 1) * amp);
      tipY = clamp01(tipY + (rand() * 2 - 1) * amp);
    }
    frames.push({
      landmarks: createPointerFrame({ tipX, tipY, pinchRatio: 0.55 }),
      nowMs: startMs + i * stepMs,
      confidence: 0.95,
    });
  }

  return frames;
}

/** Generate hover -> pinch enter -> hold (pressMs) -> release sequence for click testing. */
export function generatePointerClickSequence(opts: PointerClickSequenceOptions): SyntheticFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 33;
  const hoverMs = opts.hoverMs ?? 150;
  const releaseMs = opts.releaseMs ?? 100;
  const driftX = opts.driftXOnPress ?? 0;
  const driftY = opts.driftYOnPress ?? 0;

  const frames: SyntheticFrame[] = [];
  let now = startMs;

  // Hover phase
  const hoverEnd = startMs + hoverMs;
  while (now < hoverEnd) {
    // Apply drift only in the final <= 50ms before pinch enter if configured
    const nearEnter = hoverEnd - now <= 50;
    const tipX = nearEnter ? clamp01(opts.tipX + driftX) : opts.tipX;
    const tipY = nearEnter ? clamp01(opts.tipY + driftY) : opts.tipY;
    frames.push({
      landmarks: createPointerFrame({ tipX, tipY, pinchRatio: 0.55 }),
      nowMs: now,
      confidence: 0.95,
    });
    now += stepMs;
  }

  // Pressed phase (pinch enter < 0.28)
  const pressEnd = now + opts.pressMs;
  while (now < pressEnd) {
    frames.push({
      landmarks: createPointerFrame({
        tipX: clamp01(opts.tipX + driftX),
        tipY: clamp01(opts.tipY + driftY),
        pinchRatio: 0.15,
      }),
      nowMs: now,
      confidence: 0.95,
    });
    now += stepMs;
  }

  // Release phase (pinch exit > 0.40)
  const releaseEnd = now + releaseMs;
  while (now <= releaseEnd) {
    frames.push({
      landmarks: createPointerFrame({
        tipX: clamp01(opts.tipX + driftX),
        tipY: clamp01(opts.tipY + driftY),
        pinchRatio: 0.55,
      }),
      nowMs: now,
      confidence: 0.95,
    });
    now += stepMs;
  }

  return frames;
}

/** Generate hover -> pinch enter -> hold >= 300ms -> drag to (endX, endY) -> release sequence. */
export function generatePointerDragSequence(opts: PointerDragSequenceOptions): SyntheticFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 33;
  const hoverMs = opts.hoverMs ?? 150;
  const holdBeforeDragMs = opts.holdBeforeDragMs ?? 320;
  const releaseMs = opts.releaseMs ?? 100;

  const frames: SyntheticFrame[] = [];
  let now = startMs;

  // Hover at start
  const hoverEnd = startMs + hoverMs;
  while (now < hoverEnd) {
    frames.push({
      landmarks: createPointerFrame({ tipX: opts.startX, tipY: opts.startY, pinchRatio: 0.55 }),
      nowMs: now,
      confidence: 0.95,
    });
    now += stepMs;
  }

  // Hold pinch stationary past 300ms drag threshold
  const holdEnd = now + holdBeforeDragMs;
  while (now < holdEnd) {
    frames.push({
      landmarks: createPointerFrame({ tipX: opts.startX, tipY: opts.startY, pinchRatio: 0.15 }),
      nowMs: now,
      confidence: 0.95,
    });
    now += stepMs;
  }

  // Drag linearly from start to end while pinched
  const dragStart = now;
  const dragEnd = dragStart + opts.dragMs;
  while (now <= dragEnd) {
    const t = opts.dragMs > 0 ? Math.min(1, (now - dragStart) / opts.dragMs) : 1;
    const tipX = opts.startX + (opts.endX - opts.startX) * t;
    const tipY = opts.startY + (opts.endY - opts.startY) * t;
    frames.push({
      landmarks: createPointerFrame({ tipX, tipY, pinchRatio: 0.15 }),
      nowMs: now,
      confidence: 0.95,
    });
    now += stepMs;
  }

  // Release at end
  const releaseEnd = now + releaseMs;
  while (now <= releaseEnd) {
    frames.push({
      landmarks: createPointerFrame({ tipX: opts.endX, tipY: opts.endY, pinchRatio: 0.55 }),
      nowMs: now,
      confidence: 0.95,
    });
    now += stepMs;
  }

  return frames;
}

/**
 * Generate a still-hand hover sequence with deterministic Box-Muller Gaussian noise
 * of standard deviation `sigma` in normalized camera coordinates.
 */
export function generateNoisyStillHoverSequence(opts: {
  tipX?: number;
  tipY?: number;
  sigma: number;
  durationMs: number;
  stepMs?: number;
  startMs?: number;
  seed?: number;
}): SyntheticFrame[] {
  const tipX = opts.tipX ?? 0.5;
  const tipY = opts.tipY ?? 0.425;
  const stepMs = opts.stepMs ?? 1000 / 60;
  const startMs = opts.startMs ?? 0;
  const rand = createPrng(opts.seed ?? 99);

  const gaussian = (): number => {
    const u1 = Math.max(1e-9, rand());
    const u2 = rand();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  const count = Math.max(1, Math.floor(opts.durationMs / stepMs) + 1);
  const frames: SyntheticFrame[] = [];
  for (let i = 0; i < count; i++) {
    const nx = clamp01(tipX + gaussian() * opts.sigma);
    const ny = clamp01(tipY + gaussian() * opts.sigma);
    frames.push({
      landmarks: createPointerFrame({ tipX: nx, tipY: ny, pinchRatio: 0.55 }),
      nowMs: startMs + i * stepMs,
      confidence: 0.95,
    });
  }
  return frames;
}
