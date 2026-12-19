import type {
  Landmarks21,
  NormRect,
  Point3,
  SnapZone,
  WindowCommand,
  WindowPhase,
  WindowUpdate,
} from "../contracts/gestures";
import { OneEuroFilter } from "./oneEuro";
import {
  dist2D,
  getHandSize,
  getPinchRatio,
  isPalmFacingCamera,
  POSE_THRESHOLDS,
} from "./poseClassifier";

export type WindowPose =
  | "PINCH"
  | "FIST"
  | "TWO_FINGERS"
  | "THREE_FINGERS"
  | "THUMB_UP"
  | "OPEN_PALM";

export interface WindowModeProcessOptions {
  confidence?: number;
}

export interface WindowModeConfig {
  minConfidence: number;
  typingZoneWristY: number;
  filterMinCutoff: number;
  filterBeta: number;
  filterDCutoff: number;
  coastDurationMs: number;
  selectingCoastDurationMs: number;
  swipeCoastDurationMs: number;
  reacquireBlendMs: number;
  globalLockoutMs: number;
  closeLockoutMs: number;
  newWindowLockoutMs: number;
  missionControlCooldownMs: number;
  poseStableFrames: number;
  selectingStableFrames: number;
  poseSwitchFrames: number;
  swipePoseSwitchFrames: number;
  releasePoseFrames: number;
  releasePoseMinMs: number;
  fingerExtendedRatio: number;
  fingerCurledRatio: number;
  selectingEnterDwellMs: number;
  /** Pinch must be held this long (ms) before a grab starts (anti-accidental grab). */
  grabConfirmMs: number;
  selectingCommitDwellMs: number;
  selectingCommitLockoutMs: number;
  selectingMaxSpeed: number;
  selectingStepX: number;
  selectingCancelDwellMs: number;
  stepCooldownMs: number;
  releaseAfterCommitMs: number;
  swipeStartVelocity: number;
  swipeContinueVelocity: number;
  swipeMinDisplacement: number;
  swipeMaxDurationMs: number;
  swipeRearmSpeed: number;
  swipeRearmStillMs: number;
  swipeDisarmMinMs: number;
  swipeReturnGuardMs: number;
  swipeSensitivity: number;
  swipeSignFlipJitterMs: number;
  swipeHorizontalMinRatio: number;
  swipeReturnPeakMultiplier: number;
  maxWindows: number;
  dragGain: number;
  dragMoveIntervalMs: number;
  snapMapMinX: number;
  snapMapMaxX: number;
  snapMapMinY: number;
  snapMapMaxY: number;
  snapZoneStableMs: number;
  snapLostMinStableMs: number;
  confirmCloseDwellMs: number;
  newWindowDwellMs: number;
  thumbUpStepRatio: number;
  desktopEnterDwellMs: number;
  desktopCooldownMs: number;
  swipeMinVelocity: number;
  swipeMinNet: number;
  swipeMaxDriftRatio: number;
  swipeMinFrames: number;
  swipeWindowMs: number;
}

export const DEFAULT_WINDOW_MODE_CONFIG: Readonly<WindowModeConfig> = Object.freeze({
  minConfidence: 0.4,
  typingZoneWristY: 0.85,
  filterMinCutoff: 1.2,
  filterBeta: 20,
  filterDCutoff: 1.0,
  coastDurationMs: 500,
  selectingCoastDurationMs: 400,
  swipeCoastDurationMs: 650,
  reacquireBlendMs: 80,
  globalLockoutMs: 400,
  closeLockoutMs: 2000,
  newWindowLockoutMs: 1500,
  missionControlCooldownMs: 1200,
  poseStableFrames: 3,
  selectingStableFrames: 2,
  poseSwitchFrames: 4,
  swipePoseSwitchFrames: 6,
  releasePoseFrames: 3,
  releasePoseMinMs: 80,
  fingerExtendedRatio: 1.08,
  fingerCurledRatio: 1.0,
  selectingEnterDwellMs: 250,
  grabConfirmMs: 250,
  selectingCommitDwellMs: 700,
  selectingCommitLockoutMs: 700,
  selectingMaxSpeed: 0.25,
  selectingStepX: 0.09,
  selectingCancelDwellMs: 300,
  stepCooldownMs: 120,
  releaseAfterCommitMs: 300,
  swipeStartVelocity: 0.9,
  swipeContinueVelocity: 0.35,
  swipeMinDisplacement: 0.12,
  swipeMaxDurationMs: 500,
  swipeRearmSpeed: 0.30,
  swipeRearmStillMs: 100,
  swipeDisarmMinMs: 450,
  swipeReturnGuardMs: 800,
  swipeSensitivity: 0.7,
  swipeSignFlipJitterMs: 60,
  swipeHorizontalMinRatio: 0.8,
  swipeReturnPeakMultiplier: 1.25,
  maxWindows: 9,
  dragGain: 1.6,
  dragMoveIntervalMs: 1000 / 30,
  snapMapMinX: 0.15,
  snapMapMaxX: 0.85,
  snapMapMinY: 0.12,
  snapMapMaxY: 0.75,
  snapZoneStableMs: 120,
  snapLostMinStableMs: 300,
  confirmCloseDwellMs: 1200,
  newWindowDwellMs: 900,
  thumbUpStepRatio: 0.04,
  desktopEnterDwellMs: 250,
  desktopCooldownMs: 800,
  swipeMinVelocity: 1.4,
  swipeMinNet: 0.25,
  swipeMaxDriftRatio: 0.6,
  swipeMinFrames: 3,
  swipeWindowMs: 250,
});

export interface WindowModeUpdate extends WindowUpdate {
  debugPose?: WindowPose | null;
}

export interface WindowModeResult {
  update: WindowModeUpdate | null;
  commands: WindowCommand[];
}

export interface SwipeProgress {
  direction: "left" | "right" | null;
  progress: number;
}

export interface WindowModeEngine {
  process(
    landmarks: Landmarks21 | null,
    nowMs: number,
    options?: WindowModeProcessOptions,
  ): WindowModeResult;
  setWindowCount(n: number): void;
  setWindowRects?(rects: Array<NormRect | null>): void;
  setTileCount(n: number): void;
  setSwipeSensitivity?(s: number): void;
  getSwipeProgress?(): SwipeProgress;
  getDebugPose?(): WindowPose | null;
  reset(): void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function lerpPoint3(a: Point3, b: Point3, t: number): Point3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

type DigitState = "extended" | "curled" | "unknown";

interface WindowFingerStates {
  thumb: DigitState;
  index: DigitState;
  middle: DigitState;
  ring: DigitState;
  pinky: DigitState;
}

function classifyDigitRatio(
  distTip: number,
  distRef: number,
  extendedRatio: number,
  curledRatio: number,
): DigitState {
  if (distRef <= 1e-6) return "curled";
  const ratio = distTip / distRef;
  if (ratio > extendedRatio) return "extended";
  if (ratio < curledRatio) return "curled";
  return "unknown";
}

function getWindowFingerStates(
  landmarks: Landmarks21,
  extendedRatio: number,
  curledRatio: number,
): WindowFingerStates {
  const wrist = landmarks[0];
  const pinkyMcp = landmarks[17];

  return {
    thumb: classifyDigitRatio(
      dist2D(landmarks[4], pinkyMcp),
      dist2D(landmarks[3], pinkyMcp),
      extendedRatio,
      curledRatio,
    ),
    index: classifyDigitRatio(
      dist2D(landmarks[8], wrist),
      dist2D(landmarks[6], wrist),
      extendedRatio,
      curledRatio,
    ),
    middle: classifyDigitRatio(
      dist2D(landmarks[12], wrist),
      dist2D(landmarks[10], wrist),
      extendedRatio,
      curledRatio,
    ),
    ring: classifyDigitRatio(
      dist2D(landmarks[16], wrist),
      dist2D(landmarks[14], wrist),
      extendedRatio,
      curledRatio,
    ),
    pinky: classifyDigitRatio(
      dist2D(landmarks[20], wrist),
      dist2D(landmarks[18], wrist),
      extendedRatio,
      curledRatio,
    ),
  };
}

/**
 * Classifies a single frame into a Window Mode v6 pose in priority order:
 * PINCH > THUMB_UP > FIST > TWO_FINGERS > THREE_FINGERS > OPEN_PALM.
 * Uses window-mode finger extension tolerance (extended > 1.08, curled < 1.0)
 * with "unknown" hysteresis keeping `previousPose` instead of flipping.
 */
function classifyWindowPose(
  landmarks: Landmarks21,
  pinchActive: boolean,
  previousPose: WindowPose | null,
  cfg: Pick<WindowModeConfig, "thumbUpStepRatio" | "fingerExtendedRatio" | "fingerCurledRatio">,
): { pose: WindowPose | null; extendedCount: number } {
  const fingers = getWindowFingerStates(
    landmarks,
    cfg.fingerExtendedRatio,
    cfg.fingerCurledRatio,
  );
  const extendedCount =
    (fingers.thumb === "extended" ? 1 : 0) +
    (fingers.index === "extended" ? 1 : 0) +
    (fingers.middle === "extended" ? 1 : 0) +
    (fingers.ring === "extended" ? 1 : 0) +
    (fingers.pinky === "extended" ? 1 : 0);

  const pinchRatio = getPinchRatio(landmarks);
  if (pinchActive && pinchRatio <= POSE_THRESHOLDS.pinchExitRatio) {
    return { pose: "PINCH", extendedCount };
  }
  if (pinchRatio < POSE_THRESHOLDS.pinchEnterRatio) {
    const wrist = landmarks[0];
    const indexTipDist = dist2D(landmarks[8], wrist);
    const indexPipDist = dist2D(landmarks[6], wrist);
    const notTightFist = extendedCount > 0 || indexTipDist > indexPipDist * 1.05;
    if (notTightFist) {
      return { pose: "PINCH", extendedCount };
    }
  }

  // Local THUMB_UP: 4 fingers curled and thumb points upward.
  if (
    fingers.index === "curled" &&
    fingers.middle === "curled" &&
    fingers.ring === "curled" &&
    fingers.pinky === "curled"
  ) {
    const handSize = getHandSize(landmarks);
    const minStep = cfg.thumbUpStepRatio * handSize;
    const wrist = landmarks[0];
    const mcp = landmarks[2];
    const ip = landmarks[3];
    const tip = landmarks[4];
    if (
      handSize > 1e-6 &&
      mcp.y - ip.y > minStep &&
      ip.y - tip.y > minStep &&
      dist2D(tip, wrist) > dist2D(ip, wrist) * 1.05 &&
      // Upright only: thumb axis within ~27 degrees of vertical and tip well above the wrist.
      Math.abs(tip.x - mcp.x) <= 0.5 * (mcp.y - tip.y) &&
      wrist.y - tip.y > handSize * 0.5
    ) {
      return { pose: "THUMB_UP", extendedCount };
    }
  }

  // FIST: all 5 curled
  if (
    fingers.thumb === "curled" &&
    fingers.index === "curled" &&
    fingers.middle === "curled" &&
    fingers.ring === "curled" &&
    fingers.pinky === "curled"
  ) {
    return { pose: "FIST", extendedCount };
  }

  // TWO_FINGERS: index + middle extended, ring + pinky curled (thumb ignored, fingers together or apart)
  if (
    fingers.index === "extended" &&
    fingers.middle === "extended" &&
    fingers.ring !== "extended" &&
    fingers.pinky !== "extended"
  ) {
    return { pose: "TWO_FINGERS", extendedCount };
  }

  // THREE_FINGERS: index + middle + ring extended, pinky curled (thumb ignored)
  if (
    fingers.index === "extended" &&
    fingers.middle === "extended" &&
    fingers.ring === "extended" &&
    fingers.pinky === "curled"
  ) {
    return { pose: "THREE_FINGERS", extendedCount };
  }

  // OPEN_PALM: all 5 extended, palm facing camera
  if (
    fingers.thumb === "extended" &&
    fingers.index === "extended" &&
    fingers.middle === "extended" &&
    fingers.ring === "extended" &&
    fingers.pinky === "extended" &&
    isPalmFacingCamera(landmarks)
  ) {
    return { pose: "OPEN_PALM", extendedCount };
  }

  // Hysteresis: if any relevant digit is in the "unknown" band [1.0, 1.08],
  // keep the previous pose classification instead of flipping.
  const fourCurled =
    fingers.index === "curled" &&
    fingers.middle === "curled" &&
    fingers.ring === "curled" &&
    fingers.pinky === "curled";
  const fourExtended =
    fingers.index === "extended" &&
    fingers.middle === "extended" &&
    fingers.ring === "extended" &&
    fingers.pinky === "extended";
  const hasUnknownFinger =
    fingers.index === "unknown" ||
    fingers.middle === "unknown" ||
    fingers.ring === "unknown" ||
    fingers.pinky === "unknown" ||
    (fingers.thumb === "unknown" && (fourCurled || fourExtended));

  if (hasUnknownFinger) {
    // PINCH has its own distance-ratio exit hysteresis (> 0.40); never keep PINCH via finger unknownness.
    return { pose: previousPose === "PINCH" ? null : previousPose, extendedCount };
  }

  return { pose: null, extendedCount };
}

interface SwipeSample {
  x: number;
  y: number;
  t: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

interface SwipeParams {
  startSpeed: number;
  continueSpeed: number;
  minDisplacement: number;
  maxDurationMs: number;
  rearmSpeed: number;
  rearmStillMs: number;
  disarmMinMs: number;
  returnGuardMs: number;
}

function computeSwipeParams(s: number, rearmStillMs: number): SwipeParams {
  return {
    startSpeed: lerp(1.1, 0.4, s),
    continueSpeed: lerp(0.45, 0.15, s),
    minDisplacement: lerp(0.16, 0.06, s),
    maxDurationMs: lerp(500, 800, s),
    rearmSpeed: lerp(0.3, 0.45, s),
    rearmStillMs,
    disarmMinMs: lerp(450, 300, s),
    returnGuardMs: lerp(900, 600, s),
  };
}

interface ActiveAxisSwipe {
  dir: -1 | 1;
  startX: number;
  startY: number;
  startMs: number;
  peakSpeed: number;
  flipStartMs: number | null;
  guardedReturn: boolean;
}

class AxisSwipeDetector {
  private prevX: number | null = null;
  private prevY: number | null = null;
  private prevMs: number | null = null;
  private lastX = 0;
  private active: ActiveAxisSwipe | null = null;
  private disarmed = false;
  private stillSinceMs: number | null = null;
  private lastStepMs = -Infinity;
  private lastStepDir: -1 | 0 | 1 = 0;
  private lastStepPeakSpeed = 0;
  private sensitivity: number;

  constructor(private readonly cfg: WindowModeConfig) {
    this.sensitivity = clamp01(cfg.swipeSensitivity);
  }

  setSensitivity(s: number): void {
    this.sensitivity = Number.isFinite(s) ? clamp01(s) : DEFAULT_WINDOW_MODE_CONFIG.swipeSensitivity;
  }

  private isSuppressedByReturnGuard(a: ActiveAxisSwipe): boolean {
    return (
      a.guardedReturn &&
      a.peakSpeed <= this.cfg.swipeReturnPeakMultiplier * this.lastStepPeakSpeed
    );
  }

  isActive(): boolean {
    return this.active !== null && !this.isSuppressedByReturnGuard(this.active);
  }

  getProgress(): SwipeProgress {
    if (this.active === null || this.isSuppressedByReturnGuard(this.active)) {
      return { direction: null, progress: 0 };
    }
    const p = computeSwipeParams(this.sensitivity, this.cfg.swipeRearmStillMs);
    const disp = Math.max(0, (this.lastX - this.active.startX) * this.active.dir);
    return {
      direction: this.active.dir === 1 ? "right" : "left",
      progress: clamp01(disp / p.minDisplacement),
    };
  }

  reset(x?: number, y?: number, nowMs?: number): void {
    this.prevX = x ?? null;
    this.prevY = y ?? null;
    this.prevMs = nowMs ?? null;
    this.lastX = x ?? 0;
    this.active = null;
    this.disarmed = false;
    this.stillSinceMs = null;
    this.lastStepMs = -Infinity;
    this.lastStepDir = 0;
    this.lastStepPeakSpeed = 0;
  }

  onReacquire(x: number, y: number, nowMs: number): void {
    this.prevX = x;
    this.prevY = y;
    this.prevMs = nowMs;
    this.lastX = x;
    this.active = null;
  }

  update(x: number, y: number, handSpeed: number, nowMs: number): -1 | 0 | 1 {
    if (this.prevX === null || this.prevY === null || this.prevMs === null) {
      this.prevX = x;
      this.prevY = y;
      this.prevMs = nowMs;
      this.lastX = x;
      return 0;
    }

    const dtMs = nowMs - this.prevMs;
    if (dtMs <= 0) return 0;

    const segStartX = this.prevX;
    const segStartY = this.prevY;
    const segStartMs = this.prevMs;
    const vx = (x - segStartX) / (dtMs / 1000);
    this.prevX = x;
    this.prevY = y;
    this.prevMs = nowMs;
    this.lastX = x;

    const p = computeSwipeParams(this.sensitivity, this.cfg.swipeRearmStillMs);

    if (this.disarmed) {
      if (handSpeed < p.rearmSpeed) {
        this.stillSinceMs ??= nowMs;
      } else {
        this.stillSinceMs = null;
      }
      if (
        this.stillSinceMs !== null &&
        nowMs - this.stillSinceMs >= p.rearmStillMs &&
        nowMs - this.lastStepMs >= p.disarmMinMs
      ) {
        this.disarmed = false;
        this.stillSinceMs = null;
      } else {
        this.active = null;
        return 0;
      }
    }

    if (this.active !== null) {
      if (nowMs - this.active.startMs > p.maxDurationMs) {
        this.active = null;
      } else {
        this.active.peakSpeed = Math.max(this.active.peakSpeed, Math.abs(vx));
        if (vx * this.active.dir >= p.continueSpeed) {
          this.active.flipStartMs = null;
        } else {
          this.active.flipStartMs ??= nowMs;
          if (nowMs - this.active.flipStartMs >= this.cfg.swipeSignFlipJitterMs) {
            this.active = null;
          }
        }
      }
    }

    if (this.active === null && Math.abs(vx) >= p.startSpeed) {
      const segDx = x - segStartX;
      const segDy = y - segStartY;
      if (Math.abs(segDx) >= this.cfg.swipeHorizontalMinRatio * Math.abs(segDy)) {
        const dir: -1 | 1 = vx > 0 ? 1 : -1;
        const inReturnWindow =
          this.lastStepDir !== 0 &&
          dir === -this.lastStepDir &&
          nowMs - this.lastStepMs < p.returnGuardMs;
        this.active = {
          dir,
          startX: segStartX,
          startY: segStartY,
          startMs: segStartMs,
          peakSpeed: Math.abs(vx),
          flipStartMs: null,
          guardedReturn: inReturnWindow,
        };
      }
    }

    if (this.active !== null) {
      const dx = x - this.active.startX;
      const dy = y - this.active.startY;
      const disp = dx * this.active.dir;
      const isHorizontal = Math.abs(dx) >= this.cfg.swipeHorizontalMinRatio * Math.abs(dy);
      if (
        disp >= p.minDisplacement &&
        nowMs - this.active.startMs <= p.maxDurationMs &&
        isHorizontal &&
        !this.isSuppressedByReturnGuard(this.active)
      ) {
        const stepDir = this.active.dir;
        this.lastStepPeakSpeed = this.active.peakSpeed;
        this.disarmed = true;
        this.stillSinceMs = null;
        this.lastStepMs = nowMs;
        this.lastStepDir = stepDir;
        this.active = null;
        return stepDir;
      }
    }

    return 0;
  }
}

export function createWindowModeEngine(
  userConfig: Partial<WindowModeConfig> = {},
): WindowModeEngine {
  const cfg: WindowModeConfig = { ...DEFAULT_WINDOW_MODE_CONFIG, ...userConfig };

  const filterX = new OneEuroFilter({
    minCutoff: cfg.filterMinCutoff,
    beta: cfg.filterBeta,
    dCutoff: cfg.filterDCutoff,
  });
  const filterY = new OneEuroFilter({
    minCutoff: cfg.filterMinCutoff,
    beta: cfg.filterBeta,
    dCutoff: cfg.filterDCutoff,
  });
  const filterZ = new OneEuroFilter({
    minCutoff: cfg.filterMinCutoff,
    beta: cfg.filterBeta,
    dCutoff: cfg.filterDCutoff,
  });

  let windowCount = 0;

  let phase: WindowPhase = "idle";
  let selectedIndex = -1;
  let progress = 0;
  let dragDx = 0;
  let dragDy = 0;
  let snapZone: SnapZone | null = null;

  let lastHand: Point3 | null = null;
  let lastLiveMs: number | null = null;
  let isCoasting = false;
  let blendFromHand: Point3 | null = null;
  let blendStartMs: number | null = null;
  let lockoutUntilMs = 0;

  // Pose persistence & stability
  let activePose: WindowPose | null = null;
  let candidatePose: WindowPose | null = null;
  let candidateFrames = 0;

  // Phase timers / state
  let twoFingersEnterStartMs: number | null = null;
  let threeFingersEnterStartMs: number | null = null;

  let releaseCandidatePose: WindowPose | null = null;
  let releaseFrames = 0;
  let releaseStartMs: number | null = null;
  let selectingPinchFrames = 0;
  let pinchConfirmStartMs: number | null = null;

  const swipeX = new AxisSwipeDetector(cfg);

  let prevHandPos: { x: number; y: number } | null = null;
  let prevHandMs: number | null = null;

  let confirmCloseStartMs: number | null = null;
  let newWindowStartMs: number | null = null;
  let desktopCooldownUntilMs = 0;

  // Dragging state
  let handAtGrab: Point3 | null = null;
  let lastDragEmitMs = -Infinity;
  let snapZoneStableSinceMs: number | null = null;
  let snapCandidateZone: SnapZone | null = null;
  let snapCandidateStartMs: number | null = null;

  // Mission control swipe buffer
  let swipeHistory: SwipeSample[] = [];

  function resetFilters(): void {
    filterX.reset();
    filterY.reset();
    filterZ.reset();
  }

  function resetDwells(): void {
    twoFingersEnterStartMs = null;
    threeFingersEnterStartMs = null;
    releaseCandidatePose = null;
    releaseFrames = 0;
    releaseStartMs = null;
    selectingPinchFrames = 0;
    pinchConfirmStartMs = null;
    swipeX.reset();
    prevHandPos = null;
    prevHandMs = null;
    confirmCloseStartMs = null;
    newWindowStartMs = null;
    progress = 0;
  }

  function shiftDwellsBy(gapMs: number): void {
    if (gapMs <= 0) return;
    if (twoFingersEnterStartMs !== null) twoFingersEnterStartMs += gapMs;
    if (threeFingersEnterStartMs !== null) threeFingersEnterStartMs += gapMs;
    if (confirmCloseStartMs !== null) confirmCloseStartMs += gapMs;
    if (newWindowStartMs !== null) newWindowStartMs += gapMs;
    if (snapZoneStableSinceMs !== null) snapZoneStableSinceMs += gapMs;
    if (snapCandidateStartMs !== null) snapCandidateStartMs += gapMs;
  }

  function resetDrag(): void {
    handAtGrab = null;
    dragDx = 0;
    dragDy = 0;
    snapZone = null;
    lastDragEmitMs = -Infinity;
    snapZoneStableSinceMs = null;
    snapCandidateZone = null;
    snapCandidateStartMs = null;
  }

  function clearPoseStability(): void {
    activePose = null;
    candidatePose = null;
    candidateFrames = 0;
    swipeHistory = [];
  }

  function transitionToIdle(lockoutMs = 0, nowMs = 0): void {
    phase = "idle";
    resetDwells();
    resetDrag();
    swipeHistory = [];
    if (lockoutMs > 0) {
      lockoutUntilMs = Math.max(lockoutUntilMs, nowMs + lockoutMs);
      activePose = null;
      candidatePose = null;
      candidateFrames = 0;
    }
  }

  function buildUpdate(
    tracking: "live" | "coasting" | "lost",
    hand: Point3 | null,
    nowMs: number,
  ): WindowModeUpdate {
    return {
      phase,
      selectedIndex,
      cursor: null,
      windowCount,
      progress,
      dragDx,
      dragDy,
      snapZone,
      launcherIndex: 0,
      tileCount: 0,
      hand,
      tracking,
      timestamp: nowMs,
      debugPose: activePose,
      grabProgress:
        pinchConfirmStartMs !== null
          ? clamp01((nowMs - pinchConfirmStartMs) / cfg.grabConfirmMs)
          : 0,
    };
  }

  const SNAP_GRID: readonly (readonly (SnapZone | null)[])[] = [
    ["top-left", "top", "top-right"],
    ["left", "maximize", "right"],
    ["bottom-left", "bottom", "bottom-right"],
  ];

  function rawSnapZoneFromHand(hand: Point3): SnapZone | null {
    const sx = clamp01((hand.x - cfg.snapMapMinX) / (cfg.snapMapMaxX - cfg.snapMapMinX));
    const sy = clamp01((hand.y - cfg.snapMapMinY) / (cfg.snapMapMaxY - cfg.snapMapMinY));
    const col = sx < 1 / 3 ? 0 : sx < 2 / 3 ? 1 : 2;
    const row = sy < 1 / 3 ? 0 : sy < 2 / 3 ? 1 : 2;
    return SNAP_GRID[row][col];
  }

  function updateSnapZone(hand: Point3, nowMs: number): SnapZone | null {
    const raw = rawSnapZoneFromHand(hand);
    if (raw === snapZone) {
      snapCandidateZone = null;
      snapCandidateStartMs = null;
      return snapZone;
    }
    if (raw !== snapCandidateZone || snapCandidateStartMs === null) {
      snapCandidateZone = raw;
      snapCandidateStartMs = nowMs;
      return snapZone;
    }
    if (nowMs - snapCandidateStartMs >= cfg.snapZoneStableMs) {
      snapZone = raw;
      snapZoneStableSinceMs = nowMs;
      snapCandidateZone = null;
      snapCandidateStartMs = null;
    }
    return snapZone;
  }

  function handleHandMissing(nowMs: number): WindowModeResult {
    const commands: WindowCommand[] = [];
    candidatePose = null;
    candidateFrames = 0;
    swipeHistory = [];

    const isSwitcher = phase === "selecting" || phase === "desktop";
    const switcherCoastMs = swipeX.isActive()
      ? cfg.swipeCoastDurationMs
      : cfg.selectingCoastDurationMs;
    const stillCoasting =
      lastLiveMs !== null &&
      (isSwitcher
        ? nowMs - lastLiveMs < switcherCoastMs
        : nowMs - lastLiveMs <= cfg.coastDurationMs);

    if (stillCoasting) {
      // Coasting: hold phase, progress, hand, activePose, no commits
      isCoasting = true;
      return {
        update: buildUpdate("coasting", lastHand, nowMs),
        commands,
      };
    }

    // Coasting expired (or never seen) -> lost
    const prevLiveMs = lastLiveMs;
    isCoasting = false;
    blendFromHand = null;
    blendStartMs = null;
    resetFilters();
    lastHand = null;
    lastLiveMs = null;
    clearPoseStability();

    if (phase === "grabbing") {
      const committedSnap =
        snapZone !== null &&
        snapZoneStableSinceMs !== null &&
        prevLiveMs !== null &&
        prevLiveMs - snapZoneStableSinceMs >= cfg.snapLostMinStableMs
          ? snapZone
          : null;
      commands.push({ type: "drag_end", snap: committedSnap });
      transitionToIdle(0, nowMs);
    } else if (phase === "selecting") {
      if (selectedIndex > 0) {
        commands.push({ type: "focus", index: selectedIndex });
      }
      transitionToIdle(cfg.selectingCommitLockoutMs, nowMs);
    } else if (phase === "desktop") {
      transitionToIdle(cfg.selectingCommitLockoutMs, nowMs);
    } else if (phase !== "idle") {
      transitionToIdle(0, nowMs);
    } else {
      resetDwells();
    }

    return {
      update: buildUpdate("lost", null, nowMs),
      commands,
    };
  }

  function enterGrabbing(
    hand: Point3,
    nowMs: number,
    commands: WindowCommand[],
    index?: number,
  ): void {
    resetDwells();
    resetDrag();
    phase = "grabbing";
    handAtGrab = { ...hand };
    lastDragEmitMs = nowMs;
    snapZoneStableSinceMs = nowMs;
    commands.push(index !== undefined ? { type: "drag_begin", index } : { type: "drag_begin" });
  }

  function process(
    landmarks: Landmarks21 | null,
    nowMs: number,
    options?: WindowModeProcessOptions,
  ): WindowModeResult {
    const confidenceOk =
      options?.confidence === undefined || options.confidence >= cfg.minConfidence;

    if (!confidenceOk || landmarks === null || landmarks.length !== 21) {
      return handleHandMissing(nowMs);
    }

    // Smooth landmark 9 (middle MCP, already mirrored by pipeline)
    const rawAnchor = landmarks[9];
    const filteredHand: Point3 = {
      x: filterX.filter(rawAnchor.x, nowMs),
      y: filterY.filter(rawAnchor.y, nowMs),
      z: filterZ.filter(rawAnchor.z, nowMs),
    };

    const wasCoasting = isCoasting;
    if (isCoasting) {
      isCoasting = false;
      if (lastLiveMs !== null) {
        shiftDwellsBy(nowMs - lastLiveMs);
      }
      if (lastHand !== null) {
        blendFromHand = { ...lastHand };
        blendStartMs = nowMs;
      }
    }

    let hand: Point3 = filteredHand;
    if (blendStartMs !== null && blendFromHand !== null) {
      const blendElapsed = nowMs - blendStartMs;
      if (blendElapsed < cfg.reacquireBlendMs) {
        const t = clamp01(blendElapsed / cfg.reacquireBlendMs);
        hand = lerpPoint3(blendFromHand, filteredHand, t);
      } else {
        blendStartMs = null;
        blendFromHand = null;
      }
    }

    lastHand = hand;
    lastLiveMs = nowMs;

    const commands: WindowCommand[] = [];
    const inTypingZone = landmarks[0].y > cfg.typingZoneWristY;
    const inLockout = nowMs < lockoutUntilMs;

    const { pose: detectedPose, extendedCount } = classifyWindowPose(
      landmarks,
      phase === "grabbing",
      activePose,
      cfg,
    );

    // Pose persistence (anti-flicker):
    // - From null: TWO_FINGERS needs 2 frames (selecting entry); others need poseStableFrames (3).
    // - From an active pose: stays active until another pose (or null) is stably detected >= 4 frames.
    if (activePose === null) {
      if (detectedPose !== null) {
        if (detectedPose === candidatePose) {
          candidateFrames++;
        } else {
          candidatePose = detectedPose;
          candidateFrames = 1;
        }
        const needed =
          candidatePose === "TWO_FINGERS" ? cfg.selectingStableFrames : cfg.poseStableFrames;
        if (candidateFrames >= needed) {
          activePose = candidatePose;
          candidatePose = null;
          candidateFrames = 0;
        }
      } else {
        candidatePose = null;
        candidateFrames = 0;
      }
    } else if (detectedPose === activePose) {
      candidatePose = null;
      candidateFrames = 0;
    } else {
      if (detectedPose === candidatePose) {
        candidateFrames++;
      } else {
        candidatePose = detectedPose;
        candidateFrames = 1;
      }
      const neededPoseSwitchFrames =
        (phase === "selecting" || phase === "desktop") && swipeX.isActive()
          ? cfg.swipePoseSwitchFrames
          : cfg.poseSwitchFrames;
      if (candidateFrames >= neededPoseSwitchFrames) {
        activePose = candidatePose;
        candidatePose = null;
        candidateFrames = 0;
      }
    }

    // 1. Active grabbing phase (PINCH with hysteresis exit > 0.40)
    if (phase === "grabbing") {
      if (detectedPose !== "PINCH") {
        commands.push({ type: "drag_end", snap: snapZone });
        transitionToIdle(cfg.globalLockoutMs, nowMs);
        return { update: buildUpdate("live", hand, nowMs), commands };
      }

      if (handAtGrab !== null) {
        dragDx = clamp((hand.x - handAtGrab.x) * cfg.dragGain, -1, 1);
        dragDy = clamp((hand.y - handAtGrab.y) * cfg.dragGain, -1, 1);
      }
      snapZone = updateSnapZone(hand, nowMs);

      if (nowMs - lastDragEmitMs >= cfg.dragMoveIntervalMs) {
        lastDragEmitMs = nowMs;
        commands.push({ type: "drag_move", dx: dragDx, dy: dragDy });
      }
      return { update: buildUpdate("live", hand, nowMs), commands };
    }

    // 2. Active confirm_close phase
    if (phase === "confirm_close") {
      if (extendedCount >= 2 || activePose !== "FIST") {
        transitionToIdle(0, nowMs);
        return { update: buildUpdate("live", hand, nowMs), commands };
      }
      confirmCloseStartMs ??= nowMs;
      const elapsed = nowMs - confirmCloseStartMs;
      progress = clamp01(elapsed / cfg.confirmCloseDwellMs);
      if (elapsed >= cfg.confirmCloseDwellMs) {
        commands.push({ type: "close" });
        transitionToIdle(cfg.closeLockoutMs, nowMs);
      }
      return { update: buildUpdate("live", hand, nowMs), commands };
    }

    // 3. Active new_window phase
    if (phase === "new_window") {
      if (activePose !== "THUMB_UP") {
        transitionToIdle(0, nowMs);
        return { update: buildUpdate("live", hand, nowMs), commands };
      }
      newWindowStartMs ??= nowMs;
      const elapsed = nowMs - newWindowStartMs;
      progress = clamp01(elapsed / cfg.newWindowDwellMs);
      if (elapsed >= cfg.newWindowDwellMs) {
        commands.push({ type: "new_window" });
        transitionToIdle(cfg.newWindowLockoutMs, nowMs);
      }
      return { update: buildUpdate("live", hand, nowMs), commands };
    }

    // 4. Active selecting phase (v6 discrete swipe + release-to-select)
    if (phase === "selecting") {
      progress = 0;

      // Pinch from selecting: focus selectedIndex (if >= 0) then drag_begin{index}
      if (detectedPose === "PINCH") {
        selectingPinchFrames++;
        releaseCandidatePose = null;
        releaseFrames = 0;
        releaseStartMs = null;
        pinchConfirmStartMs ??= nowMs;
        if (
          selectingPinchFrames >= cfg.poseStableFrames &&
          nowMs - pinchConfirmStartMs >= cfg.grabConfirmMs
        ) {
          activePose = "PINCH";
          pinchConfirmStartMs = null;
          if (selectedIndex >= 0) {
            commands.push({ type: "focus", index: selectedIndex });
            enterGrabbing(hand, nowMs, commands, selectedIndex);
          } else {
            enterGrabbing(hand, nowMs, commands);
          }
          return { update: buildUpdate("live", hand, nowMs), commands };
        }
      } else {
        selectingPinchFrames = 0;
        pinchConfirmStartMs = null;
      }

      // Release-to-select: TWO_FINGERS replaced by a different pose stable >= 3 frames and >= 80ms
      if (detectedPose !== "TWO_FINGERS" && detectedPose !== "PINCH") {
        if (releaseFrames === 0 || detectedPose !== releaseCandidatePose) {
          releaseCandidatePose = detectedPose;
          releaseFrames = 1;
          releaseStartMs = nowMs;
        } else {
          releaseFrames++;
        }
        const neededReleaseFrames = swipeX.isActive()
          ? cfg.swipePoseSwitchFrames
          : cfg.releasePoseFrames;
        if (
          releaseFrames >= neededReleaseFrames &&
          releaseStartMs !== null &&
          nowMs - releaseStartMs >= cfg.releasePoseMinMs
        ) {
          if (selectedIndex > 0) {
            commands.push({ type: "focus", index: selectedIndex });
          }
          transitionToIdle(cfg.selectingCommitLockoutMs, nowMs);
          return { update: buildUpdate("live", hand, nowMs), commands };
        }
      } else if (detectedPose === "TWO_FINGERS") {
        releaseCandidatePose = null;
        releaseFrames = 0;
        releaseStartMs = null;
      }

      let speed = 0;
      if (wasCoasting) {
        swipeX.onReacquire(hand.x, hand.y, nowMs);
      } else if (prevHandPos !== null && prevHandMs !== null) {
        const dtMs = Math.max(0, nowMs - prevHandMs);
        if (dtMs > 0) {
          const dist = Math.hypot(hand.x - prevHandPos.x, hand.y - prevHandPos.y);
          speed = dist / (dtMs / 1000);
        }
      }
      prevHandPos = { x: hand.x, y: hand.y };
      prevHandMs = nowMs;

      if (!wasCoasting && detectedPose === "TWO_FINGERS") {
        const step = swipeX.update(hand.x, hand.y, speed, nowMs);
        if (step !== 0 && windowCount > 0) {
          selectedIndex = clamp(selectedIndex + step, 0, windowCount - 1);
        }
      }

      return { update: buildUpdate("live", hand, nowMs), commands };
    }

    // 5. Active desktop phase (v7 three-finger discrete x-swipe -> switch_desktop)
    if (phase === "desktop") {
      progress = 0;

      // Release to idle with no command (700ms lockout)
      if (detectedPose !== "THREE_FINGERS") {
        if (releaseFrames === 0 || detectedPose !== releaseCandidatePose) {
          releaseCandidatePose = detectedPose;
          releaseFrames = 1;
          releaseStartMs = nowMs;
        } else {
          releaseFrames++;
        }
        const neededDesktopReleaseFrames = swipeX.isActive()
          ? cfg.swipePoseSwitchFrames
          : cfg.releasePoseFrames;
        if (
          releaseFrames >= neededDesktopReleaseFrames &&
          releaseStartMs !== null &&
          nowMs - releaseStartMs >= cfg.releasePoseMinMs
        ) {
          transitionToIdle(cfg.selectingCommitLockoutMs, nowMs);
          return { update: buildUpdate("live", hand, nowMs), commands };
        }
      } else {
        releaseCandidatePose = null;
        releaseFrames = 0;
        releaseStartMs = null;
      }

      let speed = 0;
      if (wasCoasting) {
        swipeX.onReacquire(hand.x, hand.y, nowMs);
      } else if (prevHandPos !== null && prevHandMs !== null) {
        const dtMs = Math.max(0, nowMs - prevHandMs);
        if (dtMs > 0) {
          const dist = Math.hypot(hand.x - prevHandPos.x, hand.y - prevHandPos.y);
          speed = dist / (dtMs / 1000);
        }
      }
      prevHandPos = { x: hand.x, y: hand.y };
      prevHandMs = nowMs;

      if (!wasCoasting && detectedPose === "THREE_FINGERS") {
        if (nowMs < desktopCooldownUntilMs) {
          swipeX.onReacquire(hand.x, hand.y, nowMs);
        } else {
          const step = swipeX.update(hand.x, hand.y, speed, nowMs);
          if (step !== 0) {
            commands.push({
              type: "switch_desktop",
              direction: step > 0 ? "right" : "left",
            });
            desktopCooldownUntilMs = nowMs + cfg.desktopCooldownMs;
          }
        }
      }

      return { update: buildUpdate("live", hand, nowMs), commands };
    }

    // 6. Idle phase: check lockout and typing-zone guard before starting anything
    if (inLockout || inTypingZone) {
      resetDwells();
      swipeHistory = [];
      return { update: buildUpdate("live", hand, nowMs), commands };
    }

    // Priority order from idle:
    // grabbing > confirm_close > desktop (THREE_FINGERS) > selecting (TWO_FINGERS) > new_window > mission_control
    if (activePose !== "PINCH") pinchConfirmStartMs = null;
    if (activePose === "PINCH") {
      pinchConfirmStartMs ??= nowMs;
      if (nowMs - pinchConfirmStartMs >= cfg.grabConfirmMs) {
        pinchConfirmStartMs = null;
        enterGrabbing(hand, nowMs, commands);
      }
      return { update: buildUpdate("live", hand, nowMs), commands };
    }

    if (activePose === "FIST") {
      resetDwells();
      phase = "confirm_close";
      confirmCloseStartMs = nowMs;
      return { update: buildUpdate("live", hand, nowMs), commands };
    }

    if (activePose === "THREE_FINGERS") {
      twoFingersEnterStartMs = null;
      swipeHistory = [];
      threeFingersEnterStartMs ??= nowMs;
      const elapsed = nowMs - threeFingersEnterStartMs;
      if (elapsed >= cfg.desktopEnterDwellMs) {
        resetDwells();
        phase = "desktop";
        swipeX.reset(hand.x, hand.y, nowMs);
        prevHandPos = { x: hand.x, y: hand.y };
        prevHandMs = nowMs;
        progress = 0;
      }
      return { update: buildUpdate("live", hand, nowMs), commands };
    }
    if (candidatePose === "THREE_FINGERS") {
      threeFingersEnterStartMs ??= nowMs;
    } else {
      threeFingersEnterStartMs = null;
    }

    if (activePose === "TWO_FINGERS") {
      swipeHistory = [];
      twoFingersEnterStartMs ??= nowMs;
      const elapsed = nowMs - twoFingersEnterStartMs;
      if (elapsed >= cfg.selectingEnterDwellMs) {
        resetDwells();
        phase = "selecting";
        selectedIndex = windowCount > 0 ? Math.min(1, windowCount - 1) : -1;
        swipeX.reset(hand.x, hand.y, nowMs);
        prevHandPos = { x: hand.x, y: hand.y };
        prevHandMs = nowMs;
        progress = 0;
        commands.push({ type: "refresh_windows" });
      }
      return { update: buildUpdate("live", hand, nowMs), commands };
    }
    if (candidatePose === "TWO_FINGERS") {
      twoFingersEnterStartMs ??= nowMs;
    } else {
      twoFingersEnterStartMs = null;
    }

    if (activePose === "THUMB_UP") {
      resetDwells();
      swipeHistory = [];
      phase = "new_window";
      newWindowStartMs = nowMs;
      return { update: buildUpdate("live", hand, nowMs), commands };
    }

    // Mission control: OPEN_PALM vertical swipe (3+ frames)
    if (
      activePose === "OPEN_PALM" ||
      (activePose === null && detectedPose === "OPEN_PALM")
    ) {
      swipeHistory.push({ x: hand.x, y: hand.y, t: nowMs });
      swipeHistory = swipeHistory.filter((s) => nowMs - s.t <= cfg.swipeWindowMs);

      if (swipeHistory.length >= cfg.swipeMinFrames) {
        const last = swipeHistory[swipeHistory.length - 1];
        for (let k = 0; k <= swipeHistory.length - cfg.swipeMinFrames; k++) {
          const first = swipeHistory[k];
          const dtSec = (last.t - first.t) / 1000;
          if (dtSec <= 0) continue;
          const dy = last.y - first.y;
          const dx = last.x - first.x;
          const vy = dy / dtSec;
          const absDy = Math.abs(dy);
          const absDx = Math.abs(dx);
          if (
            Math.abs(vy) > cfg.swipeMinVelocity &&
            absDy > cfg.swipeMinNet &&
            absDx <= absDy * cfg.swipeMaxDriftRatio
          ) {
            commands.push({
              type: "mission_control",
              kind: vy < 0 ? "all" : "app",
            });
            swipeHistory = [];
            lockoutUntilMs = nowMs + cfg.missionControlCooldownMs;
            break;
          }
        }
      }
    } else {
      swipeHistory = [];
    }

    return { update: buildUpdate("live", hand, nowMs), commands };
  }

  function setWindowCount(n: number): void {
    windowCount = clamp(Math.floor(n), 0, cfg.maxWindows);
    if (windowCount === 0) {
      selectedIndex = -1;
    } else if (phase === "selecting" && selectedIndex < 0) {
      selectedIndex = Math.min(1, windowCount - 1);
    } else if (selectedIndex >= windowCount) {
      selectedIndex = windowCount - 1;
    }
  }

  function setWindowRects(rects: Array<NormRect | null>): void {
    setWindowCount(rects.length);
  }

  function setTileCount(_n: number): void {
    // Launcher removed in v7; kept as harmless no-op for compatibility.
  }

  function setSwipeSensitivity(s: number): void {
    swipeX.setSensitivity(s);
  }

  function getSwipeProgress(): SwipeProgress {
    if (phase !== "selecting" && phase !== "desktop") {
      return { direction: null, progress: 0 };
    }
    return swipeX.getProgress();
  }

  function getDebugPose(): WindowPose | null {
    return activePose;
  }

  function reset(): void {
    resetFilters();
    phase = "idle";
    selectedIndex = -1;
    lastHand = null;
    lastLiveMs = null;
    isCoasting = false;
    blendFromHand = null;
    blendStartMs = null;
    lockoutUntilMs = 0;
    desktopCooldownUntilMs = 0;
    clearPoseStability();
    resetDwells();
    resetDrag();
  }

  return {
    process,
    setWindowCount,
    setWindowRects,
    setTileCount,
    setSwipeSensitivity,
    getSwipeProgress,
    getDebugPose,
    reset,
  };
}
