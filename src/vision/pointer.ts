import type { Landmarks21, PointerUpdate, WindowActionKind } from "../contracts/gestures";
import { classifyPose, getFingerStates, getPinchRatio, POSE_THRESHOLDS, type RawPose } from "./poseClassifier";

export type PointerCommand =
  | { type: "move"; x: number; y: number }
  | { type: "button"; button: "left"; action: "down" | "up" }
  | { type: "window_action"; action: WindowActionKind };

export interface PointerResult {
  update: PointerUpdate | null;
  commands: PointerCommand[];
}

export interface PointerProcessOptions {
  confidence?: number;
}

export interface PointerEngineConfig {
  regionMinX: number;
  regionMaxX: number;
  regionMinY: number;
  regionMaxY: number;
  minConfidence: number;
  maxWristY: number;
  edgeSnapThreshold: number;
  edgeSnapExitThreshold: number;
  smoothing: number;
  filterMinCutoff: number;
  filterBeta: number;
  filterDCutoff: number;
  filterResetAfterMs: number;
  deadbandSpeed: number;
  deadbandDistance: number;
  accelGainMax: number;
  accelSpeedMin: number;
  accelSpeedRange: number;
  coastDurationMs: number;
  coastExtrapolateMaxMs: number;
  coastDecayTauMs: number;
  reacquireBlendMs: number;
  minMoveIntervalMs: number;
  minMoveDistance: number;
  pinchEnterRatio: number;
  pinchExitRatio: number;
  pinchOpenRatio: number;
  pinchFreezeLookbackMs: number;
  historyWindowMs: number;
  dragHoldMs: number;
  dragMoveThreshold: number;
  handLostSafetyUpMs: number;
  windowActionArmMs: number;
  windowActionCloseHoldMs: number;
  windowActionMaximizeHoldMs: number;
  windowActionMinimizeHoldMs: number;
  windowActionStableFrames: number;
  windowActionLostGraceMs: number;
  windowActionLockoutMs: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t);
}

function smoothingToFilterParams(smoothing: number): { minCutoff: number; beta: number } {
  const s = clamp01(smoothing);
  return {
    minCutoff: lerp(1.2, 0.15, s),
    beta: lerp(25, 8, s),
  };
}

const DEFAULT_SMOOTHING = 0.5;
const DEFAULT_FILTER_PARAMS = smoothingToFilterParams(DEFAULT_SMOOTHING);

export const DEFAULT_POINTER_CONFIG: Readonly<PointerEngineConfig> = Object.freeze({
  regionMinX: 0.12,
  regionMaxX: 0.88,
  regionMinY: 0.10,
  regionMaxY: 0.60,
  minConfidence: 0.35,
  maxWristY: 0.97,
  edgeSnapThreshold: 0.025,
  edgeSnapExitThreshold: 0.04,
  smoothing: DEFAULT_SMOOTHING,
  filterMinCutoff: DEFAULT_FILTER_PARAMS.minCutoff,
  filterBeta: DEFAULT_FILTER_PARAMS.beta,
  filterDCutoff: 1.0,
  filterResetAfterMs: 600,
  deadbandSpeed: 0.25,
  deadbandDistance: 0.0012,
  accelGainMax: 0.6,
  accelSpeedMin: 0.4,
  accelSpeedRange: 1.6,
  coastDurationMs: 600,
  coastExtrapolateMaxMs: 120,
  coastDecayTauMs: 60,
  reacquireBlendMs: 80,
  minMoveIntervalMs: 1000 / 60,
  minMoveDistance: 1 / 1920,
  pinchEnterRatio: POSE_THRESHOLDS.pinchEnterRatio,
  pinchExitRatio: POSE_THRESHOLDS.pinchExitRatio,
  pinchOpenRatio: 0.6,
  pinchFreezeLookbackMs: 80,
  historyWindowMs: 500,
  dragHoldMs: 300,
  dragMoveThreshold: 0.004,
  handLostSafetyUpMs: 600,
  windowActionArmMs: 2500,
  windowActionCloseHoldMs: 800,
  windowActionMaximizeHoldMs: 500,
  windowActionMinimizeHoldMs: 500,
  windowActionStableFrames: 3,
  windowActionLostGraceMs: 200,
  windowActionLockoutMs: 1500,
});

export interface PointerEngine {
  process(
    landmarks: Landmarks21 | null,
    nowMs: number,
    options?: PointerProcessOptions,
  ): PointerResult;
  setSmoothing(s: number): void;
  reset(): void;
}

interface HistorySample {
  x: number;
  y: number;
  timestamp: number;
}

function smoothingAlpha(cutoffHz: number, teSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / teSec);
}

/**
 * 1D One-Euro filter with live-updatable minCutoff and beta parameters so
 * Settings.pointerSmoothing changes do not reset filter state.
 */
class MutableOneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private readonly dCutoff: number;

  private xPrev: number | null = null;
  private edxPrev = 0;
  private lastTimestampMs: number | null = null;

  constructor(minCutoff: number, beta: number, dCutoff: number) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  setParams(minCutoff: number, beta: number): void {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  filter(value: number, timestampMs: number): number {
    if (this.xPrev === null || this.lastTimestampMs === null) {
      this.xPrev = value;
      this.edxPrev = 0;
      this.lastTimestampMs = timestampMs;
      return value;
    }

    const dtMs = timestampMs - this.lastTimestampMs;
    if (dtMs <= 0) {
      return this.xPrev;
    }

    const te = dtMs / 1000;
    const dx = (value - this.xPrev) / te;
    const alphaD = smoothingAlpha(this.dCutoff, te);
    const edx = alphaD * dx + (1 - alphaD) * this.edxPrev;

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const alpha = smoothingAlpha(cutoff, te);
    const xHat = alpha * value + (1 - alpha) * this.xPrev;

    this.xPrev = xHat;
    this.edxPrev = edx;
    this.lastTimestampMs = timestampMs;
    return xHat;
  }

  reset(): void {
    this.xPrev = null;
    this.edxPrev = 0;
    this.lastTimestampMs = null;
  }
}

function mapRegion(value: number, min: number, max: number): number {
  if (max <= min) return 0;
  return clamp01((value - min) / (max - min));
}

function computePinchProgress(ratio: number, openRatio: number): number {
  const fullPinchRatio = 0.2;
  if (openRatio <= fullPinchRatio) return 0;
  return clamp01((openRatio - ratio) / (openRatio - fullPinchRatio));
}

function poseToWindowAction(pose: RawPose | null): WindowActionKind | null {
  if (pose === "FIST") return "close";
  if (pose === "OPEN_PALM") return "maximize";
  if (pose === "PEACE") return "minimize";
  return null;
}

function holdDurationForAction(kind: WindowActionKind, cfg: PointerEngineConfig): number {
  if (kind === "close") return cfg.windowActionCloseHoldMs;
  if (kind === "maximize") return cfg.windowActionMaximizeHoldMs;
  return cfg.windowActionMinimizeHoldMs;
}

/**
 * Pure deterministic hand-as-mouse pointer engine implementing all frozen
 * Pointer Mode v2 thresholds from docs/STATE_MACHINE.md.
 */
export function createPointerEngine(config: Partial<PointerEngineConfig> = {}): PointerEngine {
  const initialSmoothing = clamp01(config.smoothing ?? DEFAULT_POINTER_CONFIG.smoothing);
  const derivedParams = smoothingToFilterParams(initialSmoothing);
  const cfg: PointerEngineConfig = {
    ...DEFAULT_POINTER_CONFIG,
    ...config,
    smoothing: initialSmoothing,
    filterMinCutoff: config.filterMinCutoff ?? derivedParams.minCutoff,
    filterBeta: config.filterBeta ?? derivedParams.beta,
  };

  const filterX = new MutableOneEuroFilter(cfg.filterMinCutoff, cfg.filterBeta, cfg.filterDCutoff);
  const filterY = new MutableOneEuroFilter(cfg.filterMinCutoff, cfg.filterBeta, cfg.filterDCutoff);

  let hasSeenHand = false;
  let hasLiveState = false;
  let lastValidHandMs: number | null = null;
  let lastMoveMs: number | null = null;
  let lastSentMove: { x: number; y: number } | null = null;
  let lastOutputX = 0;
  let lastOutputY = 0;
  let snapEdgeX: "min" | "max" | null = null;
  let snapEdgeY: "min" | "max" | null = null;
  let lastPinch = 0;

  let cursorX = 0;
  let cursorY = 0;
  let lastAcceptedSmoothX = 0;
  let lastAcceptedSmoothY = 0;
  let lastVx = 0;
  let lastVy = 0;

  let wasCoasting = false;
  let coastStartMs = 0;
  let coastStartX = 0;
  let coastStartY = 0;
  let coastVx = 0;
  let coastVy = 0;

  let isBlendingReacquire = false;
  let reacquireStartMs = 0;
  let reacquireFromX = 0;
  let reacquireFromY = 0;

  let phase: PointerUpdate["phase"] = "hover";
  let isPinching = false;
  let pinchEnterMs: number | null = null;
  let frozenX = 0;
  let frozenY = 0;
  let dragUnlocked = false;
  let history: HistorySample[] = [];

  let armedUntilMs: number | null = null;
  let lockoutUntilMs: number | null = null;
  let pendingActionKind: WindowActionKind | null = null;
  let pendingActionFrames = 0;
  let holdActionKind: WindowActionKind | null = null;
  let holdStartMs = 0;
  let holdLastSeenMs = 0;
  let holdLastProgress = 0;

  function clearWindowActionHold(): void {
    pendingActionKind = null;
    pendingActionFrames = 0;
    holdActionKind = null;
    holdStartMs = 0;
    holdLastSeenMs = 0;
    holdLastProgress = 0;
  }

  function isArmedForWindowAction(nowMs: number): boolean {
    if (armedUntilMs === null || nowMs > armedUntilMs) return false;
    if (lockoutUntilMs !== null && nowMs < lockoutUntilMs) return false;
    return true;
  }

  function setSmoothing(s: number): void {
    const clamped = clamp01(s);
    cfg.smoothing = clamped;
    const params = smoothingToFilterParams(clamped);
    cfg.filterMinCutoff = params.minCutoff;
    cfg.filterBeta = params.beta;
    filterX.setParams(params.minCutoff, params.beta);
    filterY.setParams(params.minCutoff, params.beta);
  }

  function recordHistory(x: number, y: number, nowMs: number): void {
    history.push({ x, y, timestamp: nowMs });
    const cutoff = nowMs - cfg.historyWindowMs;
    while (history.length > 1 && history[0].timestamp < cutoff) {
      history.shift();
    }
  }

  function lookupFrozenPosition(nowMs: number, fallbackX: number, fallbackY: number): { x: number; y: number } {
    if (history.length === 0) {
      return { x: fallbackX, y: fallbackY };
    }
    const targetMs = nowMs - cfg.pinchFreezeLookbackMs;
    let chosen = history[0];
    for (let i = 0; i < history.length; i++) {
      if (history[i].timestamp <= targetMs) {
        chosen = history[i];
      } else {
        break;
      }
    }
    return { x: chosen.x, y: chosen.y };
  }

  function applyEdgeSnap(
    value: number,
    currentEdge: "min" | "max" | null,
  ): { value: number; edge: "min" | "max" | null } {
    const enter = cfg.edgeSnapThreshold;
    if (enter <= 0) return { value, edge: null };
    const exit = Math.max(enter, cfg.edgeSnapExitThreshold);

    if (currentEdge === "min") {
      if (value <= exit) return { value: 0, edge: "min" };
    } else if (currentEdge === "max") {
      if (value >= 1 - exit) return { value: 1, edge: "max" };
    }

    if (value <= enter) return { value: 0, edge: "min" };
    if (value >= 1 - enter) return { value: 1, edge: "max" };
    return { value, edge: null };
  }

  function snapOutput(x: number, y: number): { x: number; y: number } {
    const sx = applyEdgeSnap(x, snapEdgeX);
    const sy = applyEdgeSnap(y, snapEdgeY);
    snapEdgeX = sx.edge;
    snapEdgeY = sy.edge;
    return { x: sx.value, y: sy.value };
  }

  function maybeEmitMove(
    commands: PointerCommand[],
    x: number,
    y: number,
    nowMs: number,
    bypassRateLimit = false,
  ): void {
    const movedEnough =
      lastSentMove === null ||
      Math.hypot(x - lastSentMove.x, y - lastSentMove.y) >= cfg.minMoveDistance;
    if (!movedEnough) return;

    if (!bypassRateLimit && lastMoveMs !== null && nowMs - lastMoveMs < cfg.minMoveIntervalMs) {
      return;
    }

    commands.push({ type: "move", x, y });
    lastSentMove = { x, y };
    lastMoveMs = nowMs;
  }

  function handleHandLost(nowMs: number): PointerResult {
    if (holdActionKind !== null) {
      if (nowMs - holdLastSeenMs <= cfg.windowActionLostGraceMs) {
        return {
          update: {
            x: lastOutputX,
            y: lastOutputY,
            phase: "hover",
            pinch: 0,
            active: true,
            tracking: "coasting",
            windowAction: { kind: holdActionKind, progress: holdLastProgress },
            timestamp: nowMs,
          },
          commands: [],
        };
      }
      clearWindowActionHold();
    } else {
      pendingActionKind = null;
      pendingActionFrames = 0;
    }

    if (!hasSeenHand || lastValidHandMs === null) {
      return { update: null, commands: [] };
    }

    const lostElapsed = nowMs - lastValidHandMs;
    const coastLimitMs = Math.min(cfg.coastDurationMs, cfg.handLostSafetyUpMs);

    if (lostElapsed <= coastLimitMs) {
      if (!wasCoasting) {
        wasCoasting = true;
        coastStartMs = lastValidHandMs;
        coastStartX = lastOutputX;
        coastStartY = lastOutputY;
        coastVx = phase === "pressed" ? 0 : lastVx;
        coastVy = phase === "pressed" ? 0 : lastVy;
      }

      const coastElapsed = Math.max(0, nowMs - coastStartMs);
      const tEffMs = Math.min(coastElapsed, cfg.coastExtrapolateMaxMs);
      const tauSec = cfg.coastDecayTauMs / 1000;
      const dispFactor = tauSec * (1 - Math.exp(-tEffMs / cfg.coastDecayTauMs));

      const snappedCoast = snapOutput(
        clamp01(coastStartX + coastVx * dispFactor),
        clamp01(coastStartY + coastVy * dispFactor),
      );
      const coastX = snappedCoast.x;
      const coastY = snappedCoast.y;

      lastOutputX = coastX;
      lastOutputY = coastY;

      const commands: PointerCommand[] = [];
      if (phase !== "pressed") {
        maybeEmitMove(commands, coastX, coastY, nowMs);
      }

      return {
        update: {
          x: coastX,
          y: coastY,
          phase,
          pinch: isPinching ? lastPinch : 0,
          active: true,
          tracking: "coasting",
          windowAction: null,
          timestamp: nowMs,
        },
        commands,
      };
    }

    wasCoasting = false;
    isBlendingReacquire = false;

    if (lostElapsed > cfg.filterResetAfterMs) {
      filterX.reset();
      filterY.reset();
      hasLiveState = false;
    }

    const commands: PointerCommand[] = [];
    if (isPinching) {
      isPinching = false;
      phase = "hover";
      dragUnlocked = false;
      pinchEnterMs = null;
      commands.push({ type: "button", button: "left", action: "up" });
    }

    return {
      update: {
        x: lastOutputX,
        y: lastOutputY,
        phase,
        pinch: 0,
        active: false,
        windowAction: null,
        timestamp: nowMs,
      },
      commands,
    };
  }

  function process(
    landmarks: Landmarks21 | null,
    nowMs: number,
    options?: PointerProcessOptions,
  ): PointerResult {
    if (landmarks === null || landmarks.length !== 21) {
      return handleHandLost(nowMs);
    }

    if (options?.confidence !== undefined && options.confidence < cfg.minConfidence) {
      return handleHandLost(nowMs);
    }

    if (landmarks[0].y >= cfg.maxWristY) {
      return handleHandLost(nowMs);
    }

    const pose = classifyPose(landmarks, { pinchActive: isPinching });
    const candidateAction = !isPinching ? poseToWindowAction(pose) : null;

    if (holdActionKind !== null) {
      if (candidateAction === holdActionKind) {
        holdLastSeenMs = nowMs;
        hasSeenHand = true;
        lastValidHandMs = nowMs;
        wasCoasting = false;

        const holdMs = holdDurationForAction(holdActionKind, cfg);
        const elapsed = Math.max(0, nowMs - holdStartMs);
        const progress = holdMs <= 0 ? 1 : clamp01(elapsed / holdMs);
        holdLastProgress = progress;

        if (elapsed >= holdMs) {
          const completedKind = holdActionKind;
          clearWindowActionHold();
          armedUntilMs = null;
          lockoutUntilMs = nowMs + cfg.windowActionLockoutMs;
          return {
            update: {
              x: lastOutputX,
              y: lastOutputY,
              phase: "hover",
              pinch: 0,
              active: true,
              tracking: "live",
              windowAction: null,
              timestamp: nowMs,
            },
            commands: [{ type: "window_action", action: completedKind }],
          };
        }

        return {
          update: {
            x: lastOutputX,
            y: lastOutputY,
            phase: "hover",
            pinch: 0,
            active: true,
            tracking: "live",
            windowAction: { kind: holdActionKind, progress },
            timestamp: nowMs,
          },
          commands: [],
        };
      }
      // Wrong pose switch or pinch started: cancel active hold immediately
      clearWindowActionHold();
    } else if (isArmedForWindowAction(nowMs)) {
      if (candidateAction !== null) {
        if (candidateAction === pendingActionKind) {
          pendingActionFrames += 1;
        } else {
          pendingActionKind = candidateAction;
          pendingActionFrames = 1;
        }

        if (pendingActionFrames >= cfg.windowActionStableFrames) {
          holdActionKind = candidateAction;
          holdStartMs = nowMs;
          holdLastSeenMs = nowMs;
          holdLastProgress = 0;
          pendingActionKind = null;
          pendingActionFrames = 0;
          hasSeenHand = true;
          lastValidHandMs = nowMs;
          wasCoasting = false;
          return {
            update: {
              x: lastOutputX,
              y: lastOutputY,
              phase: "hover",
              pinch: 0,
              active: true,
              tracking: "live",
              windowAction: { kind: holdActionKind, progress: 0 },
              timestamp: nowMs,
            },
            commands: [],
          };
        }

        if (pose === "FIST") {
          hasSeenHand = true;
          lastValidHandMs = nowMs;
          wasCoasting = false;
          return {
            update: {
              x: lastOutputX,
              y: lastOutputY,
              phase: "hover",
              pinch: 0,
              active: true,
              tracking: "live",
              windowAction: null,
              timestamp: nowMs,
            },
            commands: [],
          };
        }
      } else {
        pendingActionKind = null;
        pendingActionFrames = 0;
      }
    } else {
      pendingActionKind = null;
      pendingActionFrames = 0;
    }

    const fingers = getFingerStates(landmarks);
    const isAllowedPose =
      pose !== "FIST" && (pose === "PINCH" || pose === "OPEN_PALM" || fingers.index);
    if (!isAllowedPose) {
      return handleHandLost(nowMs);
    }

    const gapMs = lastValidHandMs !== null ? nowMs - lastValidHandMs : 0;
    if (lastValidHandMs !== null && gapMs > cfg.filterResetAfterMs) {
      filterX.reset();
      filterY.reset();
      hasLiveState = false;
      wasCoasting = false;
      isBlendingReacquire = false;
    }

    // Anchor = midpoint of thumb tip (4) and index tip (8): when the two fingers close for a pinch
    // the midpoint barely moves, so the cursor no longer slides off its target at click time.
    const tip = {
      x: (landmarks[4].x + landmarks[8].x) / 2,
      y: (landmarks[4].y + landmarks[8].y) / 2,
    };
    const rawScreenX = mapRegion(tip.x, cfg.regionMinX, cfg.regionMaxX);
    const rawScreenY = mapRegion(tip.y, cfg.regionMinY, cfg.regionMaxY);
    const smoothX = filterX.filter(rawScreenX, nowMs);
    const smoothY = filterY.filter(rawScreenY, nowMs);

    if (!hasLiveState || lastValidHandMs === null) {
      cursorX = smoothX;
      cursorY = smoothY;
      lastAcceptedSmoothX = smoothX;
      lastAcceptedSmoothY = smoothY;
      lastVx = 0;
      lastVy = 0;
      hasLiveState = true;
    } else {
      const dtSec = gapMs / 1000;
      const dx = smoothX - lastAcceptedSmoothX;
      const dy = smoothY - lastAcceptedSmoothY;
      const dist = Math.hypot(dx, dy);
      const speed = dtSec > 0 ? dist / dtSec : 0;

      if (speed < cfg.deadbandSpeed && dist < cfg.deadbandDistance) {
        lastVx = 0;
        lastVy = 0;
      } else {
        let effDx = dx;
        let effDy = dy;
        if (speed < cfg.deadbandSpeed && dist > 0) {
          const excess = (dist - cfg.deadbandDistance) / dist;
          effDx = dx * excess;
          effDy = dy * excess;
          lastAcceptedSmoothX += effDx;
          lastAcceptedSmoothY += effDy;
        } else {
          lastAcceptedSmoothX = smoothX;
          lastAcceptedSmoothY = smoothY;
        }
        const gain =
          1 + cfg.accelGainMax * clamp01((speed - cfg.accelSpeedMin) / cfg.accelSpeedRange);
        const nextX = clamp01(cursorX + effDx * gain);
        const nextY = clamp01(cursorY + effDy * gain);
        if (dtSec > 0) {
          lastVx = (nextX - cursorX) / dtSec;
          lastVy = (nextY - cursorY) / dtSec;
        }
        cursorX = nextX;
        cursorY = nextY;
      }
    }

    if (wasCoasting) {
      wasCoasting = false;
      isBlendingReacquire = true;
      reacquireStartMs = nowMs;
      reacquireFromX = lastOutputX;
      reacquireFromY = lastOutputY;
    }

    let screenX = cursorX;
    let screenY = cursorY;
    if (isBlendingReacquire) {
      const blendElapsed = nowMs - reacquireStartMs;
      if (blendElapsed >= cfg.reacquireBlendMs) {
        isBlendingReacquire = false;
      } else {
        const t = clamp01(blendElapsed / cfg.reacquireBlendMs);
        screenX = lerp(reacquireFromX, cursorX, t);
        screenY = lerp(reacquireFromY, cursorY, t);
      }
    }

    hasSeenHand = true;
    lastValidHandMs = nowMs;

    const pinchRatio = getPinchRatio(landmarks);
    const pinch = computePinchProgress(pinchRatio, cfg.pinchOpenRatio);
    lastPinch = pinch;
    const commands: PointerCommand[] = [];

    let outX = screenX;
    let outY = screenY;
    let shouldEmitMove = false;
    let bypassMoveRateLimit = false;
    let emitButtonDown = false;

    if (!isPinching) {
      if (pinchRatio < cfg.pinchEnterRatio) {
        clearWindowActionHold();
        isPinching = true;
        pinchEnterMs = nowMs;
        phase = "pressed";
        dragUnlocked = false;

        const frozen = lookupFrozenPosition(nowMs, screenX, screenY);
        frozenX = frozen.x;
        frozenY = frozen.y;
        outX = frozenX;
        outY = frozenY;

        shouldEmitMove = true;
        bypassMoveRateLimit = true;
        emitButtonDown = true;
      } else {
        phase = "hover";
        recordHistory(screenX, screenY, nowMs);
        shouldEmitMove = true;
      }
    } else if (pinchRatio > cfg.pinchExitRatio) {
      const wasPlainClick =
        phase === "pressed" && (pinchEnterMs === null || nowMs - pinchEnterMs < cfg.dragHoldMs);
      isPinching = false;
      phase = "hover";
      dragUnlocked = false;
      pinchEnterMs = null;
      armedUntilMs = wasPlainClick ? nowMs + cfg.windowActionArmMs : null;

      commands.push({ type: "button", button: "left", action: "up" });
      recordHistory(screenX, screenY, nowMs);
      shouldEmitMove = true;
    } else {
      if (pinchEnterMs !== null && nowMs - pinchEnterMs >= cfg.dragHoldMs) {
        phase = "dragging";
      }

      if (phase === "pressed") {
        outX = frozenX;
        outY = frozenY;
      } else {
        if (
          !dragUnlocked &&
          Math.hypot(screenX - frozenX, screenY - frozenY) >= cfg.dragMoveThreshold
        ) {
          dragUnlocked = true;
        }

        if (dragUnlocked) {
          outX = screenX;
          outY = screenY;
          shouldEmitMove = true;
        } else {
          outX = frozenX;
          outY = frozenY;
        }
      }
    }

    const snapped = snapOutput(outX, outY);
    outX = snapped.x;
    outY = snapped.y;

    if (shouldEmitMove) {
      maybeEmitMove(commands, outX, outY, nowMs, bypassMoveRateLimit);
    }
    if (emitButtonDown) {
      commands.push({ type: "button", button: "left", action: "down" });
    }

    lastOutputX = outX;
    lastOutputY = outY;

    return {
      update: {
        x: outX,
        y: outY,
        phase,
        pinch,
        active: true,
        tracking: "live",
        windowAction: null,
        timestamp: nowMs,
      },
      commands,
    };
  }

  function reset(): void {
    filterX.reset();
    filterY.reset();
    hasSeenHand = false;
    hasLiveState = false;
    lastValidHandMs = null;
    lastMoveMs = null;
    lastSentMove = null;
    lastOutputX = 0;
    lastOutputY = 0;
    snapEdgeX = null;
    snapEdgeY = null;
    lastPinch = 0;
    cursorX = 0;
    cursorY = 0;
    lastAcceptedSmoothX = 0;
    lastAcceptedSmoothY = 0;
    lastVx = 0;
    lastVy = 0;
    wasCoasting = false;
    coastStartMs = 0;
    coastStartX = 0;
    coastStartY = 0;
    coastVx = 0;
    coastVy = 0;
    isBlendingReacquire = false;
    reacquireStartMs = 0;
    reacquireFromX = 0;
    reacquireFromY = 0;
    phase = "hover";
    isPinching = false;
    pinchEnterMs = null;
    frozenX = 0;
    frozenY = 0;
    dragUnlocked = false;
    history = [];
    armedUntilMs = null;
    lockoutUntilMs = null;
    clearWindowActionHold();
  }

  return { process, setSmoothing, reset };
}
