import type { Landmarks21, Point3 } from "../../src/contracts/gestures";

export interface SyntheticFrame {
  landmarks: Landmarks21 | null;
  nowMs: number;
  confidence?: number;
}

export interface HandPoseOptions {
  /** Wrist X position in normalized 0..1 coordinates (default 0.5) */
  wristX?: number;
  /** Wrist Y position in normalized 0..1 coordinates (default 0.58) */
  wristY?: number;
  /** Uniform hand scale factor (1.0 -> handSize 0->9 ~= 0.16) */
  scale?: number;
  /** Handedness mirroring: "right" puts thumb on -x (mirrored screen), "left" on +x */
  hand?: "right" | "left";
}

export interface PinchOptions extends HandPoseOptions {
  /** Desired dist(4, 8) / handSize(0->9). Enter < 0.28, exit > 0.40 */
  pinchRatio?: number;
  /** Optional explicit pinch midpoint Y (overrides wristY to place midpoint(4,8).y here) */
  midpointY?: number;
  /** Optional explicit pinch midpoint X */
  midpointX?: number;
}

export interface ShushOptions {
  /** Target index fingertip X in mouth zone (0.3 < x < 0.7, default 0.5) */
  tipX?: number;
  /** Target index fingertip Y in mouth zone (y < 0.35, default 0.24) */
  tipY?: number;
  scale?: number;
}

export interface SequenceTimingOptions {
  startMs?: number;
  durationMs: number;
  /** Frame interval in ms (default 34ms ~= 29.4 FPS, safely above 33ms throttle) */
  stepMs?: number;
}

export interface SwipeOptions {
  direction: "left" | "right";
  pose?: "open_palm" | "peace";
  startMs?: number;
  stepMs?: number;
  frameCount?: number;
  /** Horizontal wrist speed in screens/s (threshold > 1.6) */
  velocityScreensPerSec?: number;
  /** Vertical drift divided by |horizontal displacement| (threshold < 0.40) */
  verticalDriftRatio?: number;
  startX?: number;
  startY?: number;
  scale?: number;
}

export interface PinchDragOptions {
  startMs?: number;
  /** Time spent holding pinch stationary before dragging */
  dwellMs: number;
  /** Time spent linearly moving pinch from startY to endY */
  dragMs: number;
  /** Optional time spent holding at endY after drag */
  holdAfterMs?: number;
  /** Optional release phase duration (pinchRatio -> 0.55) */
  releaseMs?: number;
  startY: number;
  endY: number;
  centerX?: number;
  pinchRatio?: number;
  releasePinchRatio?: number;
  stepMs?: number;
  jitterAmplitude?: number;
  seed?: number;
}

export interface PeaceScrollOptions {
  startMs?: number;
  dwellMs: number;
  dragMs: number;
  holdAfterMs?: number;
  releaseMs?: number;
  startY: number;
  endY: number;
  centerX?: number;
  stepMs?: number;
  jitterAmplitude?: number;
  seed?: number;
}

export interface SwipeWithReturnOptions extends SwipeOptions {
  /** Delay between end of forward swipe and start of opposite return stroke */
  returnDelayMs?: number;
}

export function distance2D(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function distance3D(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function handSize(lm: Landmarks21): number {
  return distance3D(lm[0], lm[9]);
}

export function isFingerExtended(lm: Landmarks21, tipIdx: number, pipIdx: number): boolean {
  const tipDist = distance3D(lm[tipIdx], lm[0]);
  const pipDist = distance3D(lm[pipIdx], lm[0]);
  return pipDist > 0 && tipDist / pipDist > 1.15;
}

export function isThumbExtended(lm: Landmarks21): boolean {
  const tipToPinky = distance3D(lm[4], lm[17]);
  const ipToPinky = distance3D(lm[3], lm[17]);
  return tipToPinky > ipToPinky * 1.1;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function makePoint(wx: number, wy: number, dx: number, dy: number, dz: number, s: number, mirrorSign: number): Point3 {
  return {
    x: clamp01(wx + dx * s * mirrorSign),
    y: clamp01(wy + dy * s),
    z: dz * s,
  };
}

interface FingerState {
  thumb: boolean;
  index: boolean;
  middle: boolean;
  ring: boolean;
  pinky: boolean;
}

/**
 * Build a 21-landmark MediaPipe hand relative to wrist(0).
 * Base offsets assume a right hand facing the camera in mirrored coordinates:
 * - fingers extend upward (-y)
 * - thumb is on the left (-x), pinky on the right (+x)
 * - handSize(0 -> 9) = 0.16 * scale
 */
function buildHand(fingers: FingerState, opts: HandPoseOptions = {}): Point3[] {
  const wx = opts.wristX ?? 0.5;
  const wy = opts.wristY ?? 0.58;
  const s = opts.scale ?? 1.0;
  const m = opts.hand === "left" ? -1 : 1;

  const p = (dx: number, dy: number, dz = 0): Point3 => makePoint(wx, wy, dx, dy, dz, s, m);

  // Palm base landmarks (0, 5, 9, 13, 17)
  const wrist = p(0, 0, 0);
  const indexMcp = p(-0.045, -0.145, -0.004);
  const middleMcp = p(0.0, -0.16, -0.005);
  const ringMcp = p(0.042, -0.148, -0.004);
  const pinkyMcp = p(0.078, -0.125, -0.003);

  // Thumb (1, 2, 3, 4)
  const thumbCmc = p(-0.042, -0.035, -0.004);
  const thumbMcp = p(-0.075, -0.078, -0.006);
  const thumbIp = fingers.thumb ? p(-0.108, -0.118, -0.008) : p(-0.035, -0.105, -0.01);
  const thumbTip = fingers.thumb ? p(-0.142, -0.155, -0.01) : p(0.005, -0.105, -0.012);

  // Helper for fingers 5..20
  const buildFinger = (
    mcp: Point3,
    xBase: number,
    yMcp: number,
    extended: boolean,
    lenScale: number
  ): [Point3, Point3, Point3, Point3] => {
    if (extended) {
      const pip = p(xBase * 1.05, yMcp - 0.068 * lenScale, -0.008);
      const dip = p(xBase * 1.1, yMcp - 0.118 * lenScale, -0.011);
      const tip = p(xBase * 1.14, yMcp - 0.165 * lenScale, -0.014);
      return [mcp, pip, dip, tip];
    }
    // Curled inward toward palm: tip is much closer to wrist than PIP (ratio ~0.72)
    const pip = p(xBase * 0.95, yMcp - 0.045 * lenScale, -0.012);
    const dip = p(xBase * 0.78, yMcp + 0.005 * lenScale, -0.016);
    const tip = p(xBase * 0.65, yMcp + 0.042 * lenScale, -0.014);
    return [mcp, pip, dip, tip];
  };

  const [iMcp, iPip, iDip, iTip] = buildFinger(indexMcp, -0.045, -0.145, fingers.index, 0.95);
  const [mMcp, mPip, mDip, mTip] = buildFinger(middleMcp, 0.0, -0.16, fingers.middle, 1.05);
  const [rMcp, rPip, rDip, rTip] = buildFinger(ringMcp, 0.042, -0.148, fingers.ring, 0.97);
  const [pMcp, pPip, pDip, pTip] = buildFinger(pinkyMcp, 0.078, -0.125, fingers.pinky, 0.8);

  return [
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
}

export function createOpenPalmFrame(opts: HandPoseOptions = {}): Landmarks21 {
  return buildHand({ thumb: true, index: true, middle: true, ring: true, pinky: true }, opts);
}

export function createFistFrame(opts: HandPoseOptions = {}): Landmarks21 {
  return buildHand({ thumb: false, index: false, middle: false, ring: false, pinky: false }, opts);
}

export function createPeaceFrame(opts: HandPoseOptions = {}): Landmarks21 {
  return buildHand({ thumb: false, index: true, middle: true, ring: false, pinky: false }, opts);
}

export function createShushFrame(opts: ShushOptions = {}): Landmarks21 {
  const s = opts.scale ?? 1.0;
  const tipX = opts.tipX ?? 0.5;
  const tipY = opts.tipY ?? 0.24;
  // In buildHand with index extended, index tip(8) offset from wrist is (-0.045*1.14*s, (-0.145 - 0.165*0.95)*s) = (-0.0513*s, -0.30175*s)
  const wristX = tipX + 0.0513 * s;
  const wristY = tipY + 0.30175 * s;
  return buildHand(
    { thumb: false, index: true, middle: false, ring: false, pinky: false },
    { wristX, wristY, scale: s }
  );
}

export function createPinchFrame(opts: PinchOptions = {}): Landmarks21 {
  const s = opts.scale ?? 1.0;
  const pinchRatio = opts.pinchRatio ?? 0.14;
  // Start with a base hand where middle/ring/pinky are extended (standard OK/pinch pose)
  const defaultMidOffsetX = -0.055 * s;
  const defaultMidOffsetY = -0.22 * s;
  const wristX = opts.midpointX !== undefined ? opts.midpointX - defaultMidOffsetX : (opts.wristX ?? 0.5);
  const wristY = opts.midpointY !== undefined ? opts.midpointY - defaultMidOffsetY : (opts.wristY ?? 0.58);

  const lm = buildHand(
    { thumb: true, index: true, middle: true, ring: true, pinky: true },
    { wristX, wristY, scale: s, hand: opts.hand }
  );

  const hs = distance3D(lm[0], lm[9]);
  const halfGap = (pinchRatio * hs) / 2;
  const midX = opts.midpointX ?? clamp01(wristX + defaultMidOffsetX);
  const midY = opts.midpointY ?? clamp01(wristY + defaultMidOffsetY);
  const midZ = -0.01 * s;

  // Position thumb tip(4) slightly below-left and index tip(8) slightly above-right of midpoint
  // so midpoint((4 + 8) / 2) is exact (midX, midY) and dist(4, 8) / handSize == pinchRatio.
  lm[4] = { x: clamp01(midX), y: clamp01(midY + halfGap), z: midZ };
  lm[8] = { x: clamp01(midX), y: clamp01(midY - halfGap), z: midZ };
  // Keep thumb IP(3) and index DIP(7) anatomically near tips
  lm[3] = { x: clamp01(midX - 0.025 * s), y: clamp01(midY + halfGap + 0.03 * s), z: midZ };
  lm[7] = { x: clamp01(midX + 0.012 * s), y: clamp01(midY - halfGap - 0.018 * s), z: midZ };

  return lm;
}

export function createTypingZoneFrame(
  pose: "open_palm" | "fist" | "peace" | "pinch" = "open_palm",
  wristY = 0.82
): Landmarks21 {
  const opts: HandPoseOptions = { wristX: 0.5, wristY };
  switch (pose) {
    case "open_palm":
      return createOpenPalmFrame(opts);
    case "fist":
      return createFistFrame(opts);
    case "peace":
      return createPeaceFrame(opts);
    case "pinch":
      return createPinchFrame({ ...opts, pinchRatio: 0.15 });
  }
}

/** Deterministic Mulberry32 PRNG for reproducible jitter tests */
export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function addJitter(
  landmarks: Landmarks21,
  opts: { amplitude: number; seed: number; zAmplitude?: number }
): Landmarks21 {
  const rand = createPrng(opts.seed);
  const amp = opts.amplitude;
  const zAmp = opts.zAmplitude ?? amp * 0.5;
  return landmarks.map((pt) => ({
    x: clamp01(pt.x + (rand() * 2 - 1) * amp),
    y: clamp01(pt.y + (rand() * 2 - 1) * amp),
    z: pt.z + (rand() * 2 - 1) * zAmp,
  }));
}

export function generateHoldSequence(
  frameFactory: (nowMs: number, index: number) => Landmarks21 | null,
  opts: SequenceTimingOptions
): SyntheticFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const frameCount = Math.max(1, Math.ceil(opts.durationMs / stepMs) + 1);
  const frames: SyntheticFrame[] = [];
  for (let idx = 0; idx < frameCount; idx++) {
    const t = startMs + idx * stepMs;
    frames.push({ landmarks: frameFactory(t, idx), nowMs: t });
  }
  return frames;
}

export function generateSwipeSequence(opts: SwipeOptions): SyntheticFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const frameCount = opts.frameCount ?? 8;
  const velocity = opts.velocityScreensPerSec ?? 2.2;
  const driftRatio = opts.verticalDriftRatio ?? 0.05;
  const dirSign = opts.direction === "right" ? 1 : -1;
  const startX = opts.startX ?? (opts.direction === "right" ? 0.22 : 0.78);
  const startY = opts.startY ?? 0.56;
  const pose = opts.pose ?? "open_palm";
  const scale = opts.scale ?? 1.0;

  const frames: SyntheticFrame[] = [];
  for (let i = 0; i < frameCount; i++) {
    const dtSec = (i * stepMs) / 1000;
    const dx = dirSign * velocity * dtSec;
    const dy = Math.abs(dx) * driftRatio;
    const poseOpts: HandPoseOptions = {
      wristX: clamp01(startX + dx),
      wristY: clamp01(startY + dy),
      scale,
    };
    const landmarks = pose === "peace" ? createPeaceFrame(poseOpts) : createOpenPalmFrame(poseOpts);
    frames.push({ landmarks, nowMs: startMs + i * stepMs });
  }
  return frames;
}

/**
 * Generates realistic hand-waving motion: open palm oscillating side-to-side fast enough
 * to exceed static-pose speed cancellation (> 1.0 hand-widths/s), while staying below
 * swipe displacement/velocity thresholds.
 */
export function generateWavingSequence(
  opts: SequenceTimingOptions & { seed?: number; centerX?: number; centerY?: number }
): SyntheticFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const centerX = opts.centerX ?? 0.5;
  const centerY = opts.centerY ?? 0.52;
  const seed = opts.seed ?? 101;

  // Amplitude 0.085 screens at freq 1.4 Hz -> peak speed = 2*pi*1.4*0.085 ~= 0.75 screens/s
  // With handSize ~= 0.16, peak speed ~= 4.7 hand-widths/s (> 1.0 hw/s cancel threshold),
  // while total half-cycle displacement is 0.17 (< 0.25 swipe displacement) and speed < 1.6 screens/s.
  return generateHoldSequence(
    (t, idx) => {
      const sec = (t - startMs) / 1000;
      const wx = centerX + 0.085 * Math.sin(2 * Math.PI * 1.4 * sec);
      const wy = centerY + 0.03 * Math.cos(2 * Math.PI * 1.4 * sec);
      const base = createOpenPalmFrame({ wristX: wx, wristY: wy });
      return addJitter(base, { amplitude: 0.004, seed: seed + idx });
    },
    { startMs, durationMs: opts.durationMs, stepMs }
  );
}

/**
 * Generates conversational hand gesticulation (talking with hands):
 * alternates hand poses frequently with moderate motion and natural jitter.
 */
export function generateTalkingSequence(
  opts: SequenceTimingOptions & { seed?: number }
): SyntheticFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const seed = opts.seed ?? 202;

  return generateHoldSequence(
    (t, idx) => {
      const sec = (t - startMs) / 1000;
      const wx = 0.5 + 0.07 * Math.sin(2 * Math.PI * 1.1 * sec);
      const wy = 0.62 + 0.08 * Math.sin(2 * Math.PI * 1.7 * sec);
      const phase = Math.floor(idx / 4) % 4;
      const poseOpts: HandPoseOptions = { wristX: wx, wristY: wy };
      let base: Landmarks21;
      if (phase === 0) {
        base = createOpenPalmFrame(poseOpts);
      } else if (phase === 1) {
        base = createPeaceFrame(poseOpts);
      } else if (phase === 2) {
        base = createFistFrame(poseOpts);
      } else {
        base = createPinchFrame({ ...poseOpts, pinchRatio: 0.5 });
      }
      return addJitter(base, { amplitude: 0.006, seed: seed + idx });
    },
    { startMs, durationMs: opts.durationMs, stepMs }
  );
}

/**
 * Generates a complete pinch-volume sequence:
 * 1) Dwell stationary at startY
 * 2) Smooth linear drag from startY to endY (with optional deterministic jitter)
 * 3) Optional hold at endY
 * 4) Optional release (pinchRatio widens > 0.40)
 */
export function generatePinchDragSequence(opts: PinchDragOptions): SyntheticFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const centerX = opts.centerX ?? 0.5;
  const pinchRatio = opts.pinchRatio ?? 0.14;
  const releaseRatio = opts.releasePinchRatio ?? 0.55;
  const jitterAmp = opts.jitterAmplitude ?? 0;
  const seed = opts.seed ?? 303;

  const frames: SyntheticFrame[] = [];
  let t = startMs;
  let idx = 0;

  const pushPinch = (midY: number, ratio: number) => {
    let lm = createPinchFrame({ midpointX: centerX, midpointY: midY, pinchRatio: ratio });
    if (jitterAmp > 0) {
      lm = addJitter(lm, { amplitude: jitterAmp, seed: seed + idx });
    }
    frames.push({ landmarks: lm, nowMs: t });
    t += stepMs;
    idx++;
  };

  // Phase 1: dwell at startY
  const dwellEnd = startMs + opts.dwellMs;
  while (t <= dwellEnd) {
    pushPinch(opts.startY, pinchRatio);
  }

  // Phase 2: drag startY -> endY
  const dragStart = t;
  const dragEnd = dragStart + opts.dragMs;
  while (t <= dragEnd) {
    const frac = opts.dragMs > 0 ? Math.min(1, (t - dragStart) / opts.dragMs) : 1;
    const y = opts.startY + (opts.endY - opts.startY) * frac;
    pushPinch(y, pinchRatio);
  }

  // Phase 3: optional hold after drag
  if (opts.holdAfterMs && opts.holdAfterMs > 0) {
    const holdEnd = t + opts.holdAfterMs;
    while (t <= holdEnd) {
      pushPinch(opts.endY, pinchRatio);
    }
  }

  // Phase 4: optional release
  if (opts.releaseMs && opts.releaseMs > 0) {
    const releaseEnd = t + opts.releaseMs;
    while (t <= releaseEnd) {
      pushPinch(opts.endY, releaseRatio);
    }
  }

  return frames;
}

/**
 * Generates a continuous PEACE_SCROLL sequence:
 * 1) Dwell stationary at startY
 * 2) Linear vertical drag from startY to endY
 * 3) Optional hold at endY
 * 4) Optional release (switches to neutral fist so peace exits)
 */
export function generatePeaceScrollSequence(opts: PeaceScrollOptions): SyntheticFrame[] {
  const startMs = opts.startMs ?? 0;
  const stepMs = opts.stepMs ?? 34;
  const centerX = opts.centerX ?? 0.5;
  const jitterAmp = opts.jitterAmplitude ?? 0;
  const seed = opts.seed ?? 404;

  const frames: SyntheticFrame[] = [];
  let t = startMs;
  let idx = 0;

  const pushFrame = (lm: Landmarks21) => {
    const out = jitterAmp > 0 ? addJitter(lm, { amplitude: jitterAmp, seed: seed + idx }) : lm;
    frames.push({ landmarks: out, nowMs: t });
    t += stepMs;
    idx++;
  };

  const dwellEnd = startMs + opts.dwellMs;
  while (t <= dwellEnd) {
    pushFrame(createPeaceFrame({ wristX: centerX, wristY: opts.startY }));
  }

  const dragStart = t;
  const dragEnd = dragStart + opts.dragMs;
  while (t <= dragEnd) {
    const frac = opts.dragMs > 0 ? Math.min(1, (t - dragStart) / opts.dragMs) : 1;
    const y = opts.startY + (opts.endY - opts.startY) * frac;
    pushFrame(createPeaceFrame({ wristX: centerX, wristY: y }));
  }

  if (opts.holdAfterMs && opts.holdAfterMs > 0) {
    const holdEnd = t + opts.holdAfterMs;
    while (t <= holdEnd) {
      pushFrame(createPeaceFrame({ wristX: centerX, wristY: opts.endY }));
    }
  }

  if (opts.releaseMs && opts.releaseMs > 0) {
    const releaseEnd = t + opts.releaseMs;
    while (t <= releaseEnd) {
      pushFrame(createFistFrame({ wristX: centerX, wristY: opts.endY }));
    }
  }

  return frames;
}

/**
 * Generates a swipe followed by an opposite-direction return stroke after `returnDelayMs`.
 */
export function generateSwipeWithReturnSequence(opts: SwipeWithReturnOptions): {
  forward: SyntheticFrame[];
  returnStroke: SyntheticFrame[];
  all: SyntheticFrame[];
} {
  const stepMs = opts.stepMs ?? 34;
  const returnDelayMs = opts.returnDelayMs ?? 120;
  const forward = generateSwipeSequence(opts);
  const lastForward = forward[forward.length - 1];
  const lastX = lastForward.landmarks ? lastForward.landmarks[0].x : 0.78;
  const lastY = lastForward.landmarks ? lastForward.landmarks[0].y : 0.56;
  const returnStartMs = lastForward.nowMs + Math.max(stepMs, returnDelayMs);

  const returnStroke = generateSwipeSequence({
    ...opts,
    direction: opts.direction === "right" ? "left" : "right",
    startMs: returnStartMs,
    startX: lastX,
    startY: lastY,
  });

  return {
    forward,
    returnStroke,
    all: [...forward, ...returnStroke],
  };
}
