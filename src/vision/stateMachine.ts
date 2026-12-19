import type {
  ActionId,
  ContinuousChannelUpdate,
  GestureEvent,
  GestureState,
  GestureType,
  Landmarks21,
  Point3,
  Settings,
} from "../contracts/gestures";
import { LandmarkOneEuroFilter, type OneEuroConfig } from "./oneEuro";
import {
  classifyPose,
  dist2D,
  getHandSize,
  getPinchMidpoint,
  getPinchRatio,
  POSE_THRESHOLDS,
  type RawPose,
} from "./poseClassifier";

/** Frozen state machine thresholds from docs/STATE_MACHINE.md. */
export const STATE_MACHINE_THRESHOLDS = Object.freeze({
  stableFramesRequired: 3,
  dwellGraceMs: 120,
  globalLockoutMs: 250,
  minConfidence: 0.6,
  typingZoneWristY: 0.75,
  openPalmMaxSpeedHandWidthsPerSec: 0.25,
  waveCancelSpeedHandWidthsPerSec: 1.0,
  swipeMinSpeedScreensPerSec: 1.6,
  swipeMinSustainedFrames: 4,
  swipeMinDisplacement: 0.25,
  swipeMaxVerticalDriftRatio: 0.4,
  swipeReturnStrokeIgnoreMs: 300,
  volumeGain: 2.0,
  volumeDeadZone: 0.02,
  volumeDispatchMinIntervalMs: 50, // 20 Hz
  volumeDispatchMinDelta: 0.01,
  scrollGain: 4.0,
  scrollDeadZone: 0.03,
  minDwellScale: 0.5,
  maxDwellScale: 2.0,
  dwellMs: Object.freeze({
    OPEN_PALM: 350,
    SWIPE_LEFT: 0,
    SWIPE_RIGHT: 0,
    PINCH_VOLUME: 400,
    MIC_MUTE: 450,
    PEACE_SCROLL: 250,
  } satisfies Record<GestureType, number>),
  cooldownMs: Object.freeze({
    OPEN_PALM: 1200,
    SWIPE_LEFT: 800,
    SWIPE_RIGHT: 800,
    PINCH_VOLUME: 300,
    MIC_MUTE: 1500,
    PEACE_SCROLL: 300,
  } satisfies Record<GestureType, number>),
});

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  enabled: Object.freeze({
    OPEN_PALM: true,
    SWIPE_LEFT: true,
    SWIPE_RIGHT: true,
    PINCH_VOLUME: true,
    MIC_MUTE: true,
    PEACE_SCROLL: true,
  }),
  dwellScale: 1.0,
  debugHud: false,
});

export const DEFAULT_BINDINGS: Readonly<Partial<Record<GestureType, ActionId>>> = Object.freeze({
  OPEN_PALM: "PLAY_PAUSE",
  SWIPE_RIGHT: "NEXT_SLIDE",
  SWIPE_LEFT: "PREV_SLIDE",
  MIC_MUTE: "MIC_TOGGLE",
  PINCH_VOLUME: "SET_VOLUME",
  PEACE_SCROLL: "SCROLL",
});

export interface GestureEngineConfig {
  settings?: {
    enabled?: Partial<Record<GestureType, boolean>>;
    dwellScale?: number;
    debugHud?: boolean;
  };
  bindings?: Partial<Record<GestureType, ActionId>>;
  /** Initial volume (0..1) used as v0 when PINCH_VOLUME locks in. Default 0.5. */
  initialVolume?: number;
  /**
   * Whether to run the built-in 21-landmark One-Euro filter inside `process()`.
   * Defaults to `false` so synthetic unit tests receive exact kinematics;
   * `VisionPipeline` runs `LandmarkOneEuroFilter` explicitly on live webcam landmarks.
   */
  useFilter?: boolean;
  oneEuro?: Partial<OneEuroConfig>;
}

export interface FrameMeta {
  /** Hand detection / handedness confidence (0..1). Frames < 0.6 are ignored. */
  confidence?: number;
}

export interface ProcessResult {
  gestures: GestureEvent[];
  continuous: ContinuousChannelUpdate[];
  state: GestureState;
  activeGesture: GestureType | null;
  detectedPose: RawPose | null;
  landmarks: Landmarks21 | null;
}

export interface GestureEngine {
  process(landmarks: Landmarks21 | null, nowMs: number, meta?: FrameMeta): ProcessResult;
  reset(): void;
  getState(): GestureState;
  getActiveGesture(): GestureType | null;
  setSettings(settings: GestureEngineConfig["settings"]): void;
  setBindings(bindings: Partial<Record<GestureType, ActionId>>): void;
  setCurrentVolume(volume: number): void;
}

export interface VolumeDispatchThrottle {
  shouldDispatch(value: number, nowMs: number): boolean;
  reset(): void;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function poseToGesture(pose: RawPose): GestureType {
  switch (pose) {
    case "OPEN_PALM":
      return "OPEN_PALM";
    case "FIST":
    case "SHUSH":
      return "MIC_MUTE";
    case "PEACE":
      return "PEACE_SCROLL";
    case "PINCH":
      return "PINCH_VOLUME";
  }
}

function isContinuousGesture(gesture: GestureType): boolean {
  return gesture === "PINCH_VOLUME" || gesture === "PEACE_SCROLL";
}

function getAnchorForPose(landmarks: Landmarks21, pose: RawPose | null, gesture: GestureType | null): Point3 {
  if (pose === "PINCH" || gesture === "PINCH_VOLUME") {
    return getPinchMidpoint(landmarks);
  }
  if (pose === "SHUSH") {
    return { ...landmarks[8] };
  }
  // Middle MCP (9) is the steady center of the palm
  return { ...landmarks[9] };
}

/**
 * Pure throttle helper matching STATE_MACHINE.md:
 * call `set_volume` throttled to 20Hz (50ms) and only if |delta| >= 0.01.
 */
export function createVolumeDispatchThrottle(
  options: { minIntervalMs?: number; minDelta?: number } = {},
): VolumeDispatchThrottle {
  const minIntervalMs = options.minIntervalMs ?? STATE_MACHINE_THRESHOLDS.volumeDispatchMinIntervalMs;
  const minDelta = options.minDelta ?? STATE_MACHINE_THRESHOLDS.volumeDispatchMinDelta;

  let lastSentMs: number | null = null;
  let lastSentValue: number | null = null;

  return {
    shouldDispatch(value: number, nowMs: number): boolean {
      if (lastSentMs === null || lastSentValue === null) {
        lastSentMs = nowMs;
        lastSentValue = value;
        return true;
      }
      if (nowMs - lastSentMs < minIntervalMs) {
        return false;
      }
      if (Math.abs(value - lastSentValue) < minDelta) {
        return false;
      }
      lastSentMs = nowMs;
      lastSentValue = value;
      return true;
    },
    reset(): void {
      lastSentMs = null;
      lastSentValue = null;
    },
  };
}

/**
 * Pure, deterministic gesture state machine (zero DOM or wall-clock globals).
 * All timestamps (`nowMs`) are supplied explicitly by the caller.
 */
export class GestureStateMachine implements GestureEngine {
  private settings: Settings;
  private bindings: Partial<Record<GestureType, ActionId>>;
  private currentVolume: number;
  private readonly landmarkFilter: LandmarkOneEuroFilter | null;

  private state: GestureState = "IDLE";
  private activeGesture: GestureType | null = null;
  private activePose: RawPose | null = null;
  private lastAnchor: Point3 = { x: 0.5, y: 0.5, z: 0 };

  // Stability tracking (requires >= 3 consecutive frames before DWELLING)
  private stablePose: RawPose | null = null;
  private stableCount = 0;

  // Dwell tracking
  private dwellStartMs = 0;
  private poseLostSinceMs: number | null = null;

  // Cooldown & global lockout tracking
  private cooldownEndMs = 0;
  private globalLockoutUntilMs = 0;

  // Continuous channel lock-in state
  private continuousY0 = 0.5;
  private continuousV0 = 0.5;
  private lastContinuousValue = 0;

  // Motion & swipe tracking
  private prevWrist: Point3 | null = null;
  private prevTimestampMs: number | null = null;
  private swipeDir: -1 | 0 | 1 = 0;
  private swipeCount = 0;
  private swipeStartX = 0;
  private swipeStartY = 0;
  private lastSwipeDir: -1 | 0 | 1 = 0;
  private returnStrokeIgnoreUntilMs = 0;

  constructor(config: GestureEngineConfig = {}) {
    this.settings = {
      enabled: { ...DEFAULT_SETTINGS.enabled, ...config.settings?.enabled },
      dwellScale: clamp(
        config.settings?.dwellScale ?? DEFAULT_SETTINGS.dwellScale,
        STATE_MACHINE_THRESHOLDS.minDwellScale,
        STATE_MACHINE_THRESHOLDS.maxDwellScale,
      ),
      debugHud: config.settings?.debugHud ?? DEFAULT_SETTINGS.debugHud,
    };
    this.bindings = { ...DEFAULT_BINDINGS, ...config.bindings };
    this.currentVolume = clamp(config.initialVolume ?? 0.5, 0, 1);
    this.landmarkFilter = config.useFilter ? new LandmarkOneEuroFilter(config.oneEuro) : null;
  }

  getState(): GestureState {
    return this.state;
  }

  getActiveGesture(): GestureType | null {
    return this.activeGesture;
  }

  setSettings(settings: GestureEngineConfig["settings"]): void {
    if (!settings) return;
    this.settings = {
      enabled: { ...this.settings.enabled, ...settings.enabled },
      dwellScale:
        settings.dwellScale !== undefined
          ? clamp(
              settings.dwellScale,
              STATE_MACHINE_THRESHOLDS.minDwellScale,
              STATE_MACHINE_THRESHOLDS.maxDwellScale,
            )
          : this.settings.dwellScale,
      debugHud: settings.debugHud ?? this.settings.debugHud,
    };
  }

  setBindings(bindings: Partial<Record<GestureType, ActionId>>): void {
    this.bindings = { ...bindings };
  }

  setCurrentVolume(volume: number): void {
    this.currentVolume = clamp(volume, 0, 1);
  }

  reset(): void {
    this.state = "IDLE";
    this.activeGesture = null;
    this.activePose = null;
    this.stablePose = null;
    this.stableCount = 0;
    this.dwellStartMs = 0;
    this.poseLostSinceMs = null;
    this.cooldownEndMs = 0;
    this.globalLockoutUntilMs = 0;
    this.continuousY0 = 0.5;
    this.continuousV0 = this.currentVolume;
    this.lastContinuousValue = 0;
    this.prevWrist = null;
    this.prevTimestampMs = null;
    this.resetSwipe();
    this.lastSwipeDir = 0;
    this.returnStrokeIgnoreUntilMs = 0;
    this.landmarkFilter?.reset();
  }

  private resetSwipe(): void {
    this.swipeDir = 0;
    this.swipeCount = 0;
    this.swipeStartX = 0;
    this.swipeStartY = 0;
  }

  private isGestureEnabled(gesture: GestureType): boolean {
    return this.settings.enabled[gesture] !== false;
  }

  private effectiveDwellMs(gesture: GestureType): number {
    return STATE_MACHINE_THRESHOLDS.dwellMs[gesture] * this.settings.dwellScale;
  }

  private enterCooldown(gesture: GestureType, nowMs: number): void {
    const cooldownMs = STATE_MACHINE_THRESHOLDS.cooldownMs[gesture];
    this.state = "COOLDOWN";
    this.activeGesture = gesture;
    this.activePose = null;
    this.stablePose = null;
    this.stableCount = 0;
    this.poseLostSinceMs = null;
    this.cooldownEndMs = nowMs + cooldownMs;
    this.globalLockoutUntilMs = this.cooldownEndMs + STATE_MACHINE_THRESHOLDS.globalLockoutMs;
    this.resetSwipe();
  }

  private transitionToIdle(nowMs: number, gesturesOut: GestureEvent[]): void {
    const prevGesture = this.activeGesture ?? "OPEN_PALM";
    this.state = "IDLE";
    this.activeGesture = null;
    this.activePose = null;
    this.stablePose = null;
    this.stableCount = 0;
    this.poseLostSinceMs = null;
    gesturesOut.push({
      type: prevGesture,
      state: "IDLE",
      progress: 0,
      anchor: { ...this.lastAnchor },
      timestamp: nowMs,
    });
  }

  process(rawLandmarks: Landmarks21 | null, nowMs: number, meta?: FrameMeta): ProcessResult {
    const gestures: GestureEvent[] = [];
    const continuous: ContinuousChannelUpdate[] = [];

    // Anti-false-trigger rule 1: ignore frames with confidence < 0.6
    let validInput: Landmarks21 | null =
      rawLandmarks !== null &&
      rawLandmarks.length === 21 &&
      (meta?.confidence === undefined || meta.confidence >= STATE_MACHINE_THRESHOLDS.minConfidence)
        ? rawLandmarks
        : null;

    if (this.landmarkFilter !== null) {
      validInput = this.landmarkFilter.filter(validInput, nowMs);
    }

    // 1. Check COOLDOWN expiration first
    if (this.state === "COOLDOWN") {
      if (nowMs < this.cooldownEndMs) {
        this.updateWristHistory(validInput, nowMs);
        this.resetSwipe();
        return {
          gestures,
          continuous,
          state: this.state,
          activeGesture: this.activeGesture,
          detectedPose: validInput ? classifyPose(validInput) : null,
          landmarks: validInput,
        };
      }
      // Cooldown finished -> IDLE (globalLockoutUntilMs was already anchored to cooldownEndMs + 250)
      this.transitionToIdle(nowMs, gestures);
    }

    // 2. Handle hand loss (null landmarks)
    if (validInput === null) {
      if (this.state === "DWELLING") {
        // STATE_MACHINE.md: hand leaves frame aborts DWELLING immediately -> one IDLE event
        this.transitionToIdle(nowMs, gestures);
      } else if (this.state === "CONTINUOUS_ACTIVE" && this.activeGesture !== null) {
        this.exitContinuous(this.activeGesture, nowMs, gestures, continuous);
      } else {
        this.stablePose = null;
        this.stableCount = 0;
      }
      this.prevWrist = null;
      this.prevTimestampMs = null;
      this.resetSwipe();
      return {
        gestures,
        continuous,
        state: this.state,
        activeGesture: this.activeGesture,
        detectedPose: null,
        landmarks: null,
      };
    }

    // 3. Classify pose (with pinch hysteresis when already tracking PINCH_VOLUME)
    const pinchActive =
      this.activeGesture === "PINCH_VOLUME" &&
      (this.state === "DWELLING" || this.state === "CONTINUOUS_ACTIVE");
    const detectedPose = classifyPose(validInput, { pinchActive });

    const wrist = validInput[0];
    const handSize = Math.max(getHandSize(validInput), 1e-4);

    // Compute wrist velocity
    let handSpeedHwPerSec = 0;
    let wristVxScreensPerSec = 0;
    if (this.prevWrist !== null && this.prevTimestampMs !== null) {
      const dtMs = nowMs - this.prevTimestampMs;
      if (dtMs > 0) {
        const dtSec = dtMs / 1000;
        handSpeedHwPerSec = dist2D(wrist, this.prevWrist) / dtSec / handSize;
        wristVxScreensPerSec = (wrist.x - this.prevWrist.x) / dtSec;
      }
    }

    const anchor = getAnchorForPose(validInput, detectedPose, this.activeGesture);
    this.lastAnchor = anchor;

    // 4. Handle CONTINUOUS_ACTIVE state
    if (this.state === "CONTINUOUS_ACTIVE" && this.activeGesture !== null) {
      if (this.activeGesture === "PINCH_VOLUME") {
        const pinchRatio = getPinchRatio(validInput);
        if (pinchRatio > POSE_THRESHOLDS.pinchExitRatio) {
          this.exitContinuous("PINCH_VOLUME", nowMs, gestures, continuous);
        } else {
          const mid = getPinchMidpoint(validInput);
          this.lastAnchor = mid;
          const dy = this.continuousY0 - mid.y;
          const value =
            Math.abs(dy) < STATE_MACHINE_THRESHOLDS.volumeDeadZone
              ? this.continuousV0
              : clamp(this.continuousV0 + dy * STATE_MACHINE_THRESHOLDS.volumeGain, 0, 1);
          this.lastContinuousValue = value;
          this.currentVolume = value;

          continuous.push({
            channel: "volume",
            value,
            active: true,
            timestamp: nowMs,
          });
          gestures.push({
            type: "PINCH_VOLUME",
            state: "CONTINUOUS_ACTIVE",
            progress: 1,
            anchor: mid,
            timestamp: nowMs,
          });
        }
      } else if (this.activeGesture === "PEACE_SCROLL") {
        if (detectedPose !== "PEACE") {
          this.exitContinuous("PEACE_SCROLL", nowMs, gestures, continuous);
        } else {
          const dy = this.continuousY0 - anchor.y;
          const value =
            Math.abs(dy) < STATE_MACHINE_THRESHOLDS.scrollDeadZone
              ? 0
              : clamp(dy * STATE_MACHINE_THRESHOLDS.scrollGain, -1, 1);
          this.lastContinuousValue = value;

          continuous.push({
            channel: "scroll",
            value,
            active: true,
            timestamp: nowMs,
          });
          gestures.push({
            type: "PEACE_SCROLL",
            state: "CONTINUOUS_ACTIVE",
            progress: 1,
            anchor,
            timestamp: nowMs,
          });
        }
      }

      this.updateWristHistory(validInput, nowMs);
      return {
        gestures,
        continuous,
        state: this.state,
        activeGesture: this.activeGesture,
        detectedPose,
        landmarks: validInput,
      };
    }

    // 5. Global lockout check (250ms after any TRIGGERED/COOLDOWN end)
    const inGlobalLockout = nowMs < this.globalLockoutUntilMs;

    // 6. Swipe check (eligible in IDLE or DWELLING when not in global lockout)
    if (!inGlobalLockout) {
      const swipeEvent = this.checkSwipe(
        detectedPose,
        wrist,
        wristVxScreensPerSec,
        anchor,
        nowMs,
      );
      if (swipeEvent !== null) {
        gestures.push(swipeEvent);
        this.enterCooldown(swipeEvent.type, nowMs);
        this.lastSwipeDir = swipeEvent.type === "SWIPE_RIGHT" ? 1 : -1;
        this.returnStrokeIgnoreUntilMs =
          nowMs + STATE_MACHINE_THRESHOLDS.swipeReturnStrokeIgnoreMs;
        this.updateWristHistory(validInput, nowMs);
        return {
          gestures,
          continuous,
          state: this.state,
          activeGesture: this.activeGesture,
          detectedPose,
          landmarks: validInput,
        };
      }
    } else {
      this.resetSwipe();
    }

    // 7. Handle DWELLING state
    if (this.state === "DWELLING" && this.activeGesture !== null) {
      // Anti-false-trigger rule 3: hand speed > 1.0 hand-widths/s cancels dwell for static poses (waving)
      if (handSpeedHwPerSec > STATE_MACHINE_THRESHOLDS.waveCancelSpeedHandWidthsPerSec) {
        this.transitionToIdle(nowMs, gestures);
        this.updateWristHistory(validInput, nowMs);
        return {
          gestures,
          continuous,
          state: this.state,
          activeGesture: this.activeGesture,
          detectedPose,
          landmarks: validInput,
        };
      }

      // Check whether current frame still satisfies the active dwelling pose
      const poseMatches =
        detectedPose !== null &&
        detectedPose === this.activePose &&
        (detectedPose !== "OPEN_PALM" ||
          handSpeedHwPerSec < STATE_MACHINE_THRESHOLDS.openPalmMaxSpeedHandWidthsPerSec);

      if (!poseMatches) {
        if (this.poseLostSinceMs === null) {
          this.poseLostSinceMs = nowMs;
        }
        if (nowMs - this.poseLostSinceMs > STATE_MACHINE_THRESHOLDS.dwellGraceMs) {
          this.transitionToIdle(nowMs, gestures);
        }
        this.updateWristHistory(validInput, nowMs);
        return {
          gestures,
          continuous,
          state: this.state,
          activeGesture: this.activeGesture,
          detectedPose,
          landmarks: validInput,
        };
      }

      // Pose matched: clear grace timer and evaluate dwell progress
      this.poseLostSinceMs = null;
      const dwellMs = this.effectiveDwellMs(this.activeGesture);
      const elapsed = nowMs - this.dwellStartMs;
      const progress = dwellMs <= 0 ? 1 : clamp(elapsed / dwellMs, 0, 1);

      if (elapsed >= dwellMs) {
        if (isContinuousGesture(this.activeGesture)) {
          this.enterContinuous(this.activeGesture, anchor, nowMs, gestures, continuous);
        } else {
          const gestureType = this.activeGesture;
          const action = this.bindings[gestureType];
          const event: GestureEvent = {
            type: gestureType,
            state: "TRIGGERED",
            progress: 1,
            anchor,
            timestamp: nowMs,
            ...(action !== undefined ? { action } : {}),
          };
          gestures.push(event);
          this.enterCooldown(gestureType, nowMs);
        }
      } else {
        gestures.push({
          type: this.activeGesture,
          state: "DWELLING",
          progress,
          anchor,
          timestamp: nowMs,
        });
      }

      this.updateWristHistory(validInput, nowMs);
      return {
        gestures,
        continuous,
        state: this.state,
        activeGesture: this.activeGesture,
        detectedPose,
        landmarks: validInput,
      };
    }

    // 8. IDLE state: check lockout, typing zone, static speed, and 3-frame stability
    if (inGlobalLockout || wrist.y > STATE_MACHINE_THRESHOLDS.typingZoneWristY) {
      this.stablePose = null;
      this.stableCount = 0;
      this.updateWristHistory(validInput, nowMs);
      return {
        gestures,
        continuous,
        state: this.state,
        activeGesture: this.activeGesture,
        detectedPose,
        landmarks: validInput,
      };
    }

    // Validate static pose eligibility
    let candidatePose: RawPose | null = detectedPose;
    if (
      candidatePose === "OPEN_PALM" &&
      handSpeedHwPerSec >= STATE_MACHINE_THRESHOLDS.openPalmMaxSpeedHandWidthsPerSec
    ) {
      candidatePose = null;
    } else if (
      candidatePose !== null &&
      handSpeedHwPerSec > STATE_MACHINE_THRESHOLDS.waveCancelSpeedHandWidthsPerSec
    ) {
      candidatePose = null;
    }

    if (candidatePose === null) {
      this.stablePose = null;
      this.stableCount = 0;
    } else {
      const gesture = poseToGesture(candidatePose);
      if (!this.isGestureEnabled(gesture)) {
        this.stablePose = null;
        this.stableCount = 0;
      } else {
        if (this.stablePose === candidatePose) {
          this.stableCount += 1;
        } else {
          this.stablePose = candidatePose;
          this.stableCount = 1;
        }

        if (this.stableCount >= STATE_MACHINE_THRESHOLDS.stableFramesRequired) {
          this.state = "DWELLING";
          this.activeGesture = gesture;
          this.activePose = candidatePose;
          this.dwellStartMs = nowMs;
          this.poseLostSinceMs = null;
          gestures.push({
            type: gesture,
            state: "DWELLING",
            progress: 0,
            anchor,
            timestamp: nowMs,
          });
        }
      }
    }

    this.updateWristHistory(validInput, nowMs);
    return {
      gestures,
      continuous,
      state: this.state,
      activeGesture: this.activeGesture,
      detectedPose,
      landmarks: validInput,
    };
  }

  private checkSwipe(
    detectedPose: RawPose | null,
    wrist: Point3,
    wristVxScreensPerSec: number,
    anchor: Point3,
    nowMs: number,
  ): GestureEvent | null {
    // Swipe requires OPEN_PALM or PEACE pose
    if (detectedPose !== "OPEN_PALM" && detectedPose !== "PEACE") {
      this.resetSwipe();
      return null;
    }

    // Need previous frame for velocity
    if (this.prevWrist === null || this.prevTimestampMs === null) {
      return null;
    }

    const absVx = Math.abs(wristVxScreensPerSec);
    if (absVx <= STATE_MACHINE_THRESHOLDS.swipeMinSpeedScreensPerSec) {
      this.resetSwipe();
      return null;
    }

    const dir: -1 | 1 = wristVxScreensPerSec > 0 ? 1 : -1;

    // Return-stroke suppression: opposite-direction swing within 300ms of previous swipe
    if (nowMs <= this.returnStrokeIgnoreUntilMs && dir === -this.lastSwipeDir) {
      this.resetSwipe();
      return null;
    }

    if (this.swipeDir !== dir) {
      // Typing zone guard: swipe cannot start from low typing zone
      if (
        this.prevWrist.y > STATE_MACHINE_THRESHOLDS.typingZoneWristY ||
        wrist.y > STATE_MACHINE_THRESHOLDS.typingZoneWristY
      ) {
        this.resetSwipe();
        return null;
      }
      this.swipeDir = dir;
      this.swipeCount = 1;
      this.swipeStartX = this.prevWrist.x;
      this.swipeStartY = this.prevWrist.y;
    } else {
      this.swipeCount += 1;
    }

    if (this.swipeCount < STATE_MACHINE_THRESHOLDS.swipeMinSustainedFrames) {
      return null;
    }

    const netDx = Math.abs(wrist.x - this.swipeStartX);
    const netDy = Math.abs(wrist.y - this.swipeStartY);
    if (netDx <= STATE_MACHINE_THRESHOLDS.swipeMinDisplacement) {
      return null;
    }
    if (netDy >= netDx * STATE_MACHINE_THRESHOLDS.swipeMaxVerticalDriftRatio) {
      return null;
    }

    const swipeType: GestureType = dir > 0 ? "SWIPE_RIGHT" : "SWIPE_LEFT";
    if (!this.isGestureEnabled(swipeType)) {
      this.resetSwipe();
      return null;
    }

    const action = this.bindings[swipeType];
    return {
      type: swipeType,
      state: "TRIGGERED",
      progress: 1,
      anchor,
      timestamp: nowMs,
      ...(action !== undefined ? { action } : {}),
    };
  }

  private enterContinuous(
    gesture: GestureType,
    anchor: Point3,
    nowMs: number,
    gesturesOut: GestureEvent[],
    continuousOut: ContinuousChannelUpdate[],
  ): void {
    this.state = "CONTINUOUS_ACTIVE";
    this.activeGesture = gesture;
    this.poseLostSinceMs = null;
    this.continuousY0 = anchor.y;
    this.resetSwipe();

    if (gesture === "PINCH_VOLUME") {
      this.continuousV0 = this.currentVolume;
      this.lastContinuousValue = this.continuousV0;
      continuousOut.push({
        channel: "volume",
        value: this.continuousV0,
        active: true,
        timestamp: nowMs,
      });
    } else {
      this.lastContinuousValue = 0;
      continuousOut.push({
        channel: "scroll",
        value: 0,
        active: true,
        timestamp: nowMs,
      });
    }

    gesturesOut.push({
      type: gesture,
      state: "CONTINUOUS_ACTIVE",
      progress: 1,
      anchor,
      timestamp: nowMs,
    });
  }

  private exitContinuous(
    gesture: GestureType,
    nowMs: number,
    gesturesOut: GestureEvent[],
    continuousOut: ContinuousChannelUpdate[],
  ): void {
    const channel: "volume" | "scroll" = gesture === "PINCH_VOLUME" ? "volume" : "scroll";
    const finalValue = channel === "volume" ? this.lastContinuousValue : 0;

    continuousOut.push({
      channel,
      value: finalValue,
      active: false,
      timestamp: nowMs,
    });

    this.enterCooldown(gesture, nowMs);

    gesturesOut.push({
      type: gesture,
      state: "COOLDOWN",
      progress: 0,
      anchor: { ...this.lastAnchor },
      timestamp: nowMs,
    });
  }

  private updateWristHistory(landmarks: Landmarks21 | null, nowMs: number): void {
    if (landmarks === null) {
      this.prevWrist = null;
      this.prevTimestampMs = null;
      return;
    }
    this.prevWrist = { ...landmarks[0] };
    this.prevTimestampMs = nowMs;
  }
}

/**
 * Factory for a pure, side-effect-free gesture state machine suitable for
 * live webcam pipelines and deterministic unit testing with synthetic frames.
 */
export function createGestureEngine(config: GestureEngineConfig = {}): GestureEngine {
  return new GestureStateMachine(config);
}
