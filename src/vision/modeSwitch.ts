import type { Landmarks21 } from "../contracts/gestures";
import { dist2D, getHandSize } from "./poseClassifier";

export type ModeSwitchKind = "cycle" | "idle";

export interface ModeSwitchConfig {
  /** Continuous SHAKA / SIDEWAYS_THUMB hold duration required to fire (ms). */
  holdMs: number;
  /** Maximum pose/hand dropout tolerated without resetting the hold (ms). */
  dropoutToleranceMs: number;
  /** Total time from pose loss for progress to decay back to 0 (ms). */
  decayMs: number;
  /** Minimum lockout duration after firing before re-arming (ms). */
  lockoutMs: number;
  /** Minimum continuous non-trigger release duration after firing before re-arming (ms). */
  releaseRequiredMs: number;
  /** Minimum dist(thumbTip=4, indexMCP=5) / handSize(0->9) for thumb extended in SHAKA. */
  thumbIndexMcpMinRatio: number;
  /** Minimum dist(pinkyTip=20, wrist=0) / dist(pinkyPIP=18, wrist=0) for pinky extended. */
  pinkyExtendedRatio: number;
  /** Maximum dist(tip, wrist) / dist(pip, wrist) for curled fingers. */
  curledRatio: number;
  /** Minimum dist(thumbTip=4, thumbMCP=2) / handSize(0->9) for SIDEWAYS_THUMB extended. */
  sidewaysThumbMinRatio: number;
  /** Maximum |dy| / |dx| for MCP(2)->tip(4) in SIDEWAYS_THUMB (0.58 ≈ 30 degrees). */
  sidewaysThumbMaxSlope: number;
}

export const DEFAULT_MODE_SWITCH_CONFIG: Readonly<ModeSwitchConfig> = Object.freeze({
  holdMs: 1200,
  dropoutToleranceMs: 150,
  decayMs: 200,
  lockoutMs: 2000,
  releaseRequiredMs: 300,
  thumbIndexMcpMinRatio: 0.45,
  pinkyExtendedRatio: 1.08,
  curledRatio: 1.0,
  sidewaysThumbMinRatio: 0.5,
  sidewaysThumbMaxSlope: 0.58,
});

export interface ModeSwitchDetection {
  progress: number;
  fired: boolean;
  kind: ModeSwitchKind;
  hand: { x: number; y: number } | null;
}

export interface ModeSwitchDetector {
  process(landmarks: Landmarks21 | null, nowMs: number): ModeSwitchDetection;
  reset(): void;
}

function fingerRatio(landmarks: Landmarks21, tipIdx: number, pipIdx: number): number {
  const wrist = landmarks[0];
  const pipDist = dist2D(landmarks[pipIdx], wrist);
  if (pipDist <= 1e-6) return 0;
  return dist2D(landmarks[tipIdx], wrist) / pipDist;
}

/**
 * Classifies the SHAKA pose from 21 camera landmarks (palm may face either way):
 * - thumb extended: tip(4) clearly away from index MCP(5), relative to hand size(0->9)
 * - pinky extended: tip(20)/pip(18) distance from wrist ratio > 1.08
 * - index(8/6), middle(12/10), ring(16/14) curled: ratio < 1.0
 */
export function isShakaPose(
  landmarks: Landmarks21,
  config: ModeSwitchConfig = DEFAULT_MODE_SWITCH_CONFIG,
): boolean {
  if (landmarks.length < 21) return false;
  const handSize = getHandSize(landmarks);
  if (handSize <= 1e-6) return false;

  const thumbAwayRatio = dist2D(landmarks[4], landmarks[5]) / handSize;
  if (thumbAwayRatio <= config.thumbIndexMcpMinRatio) return false;

  const pinkyRatio = fingerRatio(landmarks, 20, 18);
  if (pinkyRatio <= config.pinkyExtendedRatio) return false;

  const indexRatio = fingerRatio(landmarks, 8, 6);
  const middleRatio = fingerRatio(landmarks, 12, 10);
  const ringRatio = fingerRatio(landmarks, 16, 14);

  return (
    indexRatio < config.curledRatio &&
    middleRatio < config.curledRatio &&
    ringRatio < config.curledRatio
  );
}

/**
 * Classifies the SIDEWAYS_THUMB pose from 21 camera landmarks (v20):
 * - index(8/6), middle(12/10), ring(16/14), pinky(20/18) curled: ratio < 1.0
 * - thumb extended: dist(tip=4, thumbMCP=2) > 0.5 * handSize(0->9)
 * - thumb pointing roughly horizontally: |dy| <= 0.58 * |dx| for MCP(2) -> tip(4)
 */
export function isSidewaysThumbPose(
  landmarks: Landmarks21,
  config: ModeSwitchConfig = DEFAULT_MODE_SWITCH_CONFIG,
): boolean {
  if (landmarks.length < 21) return false;
  const handSize = getHandSize(landmarks);
  if (handSize <= 1e-6) return false;

  if (
    fingerRatio(landmarks, 8, 6) >= config.curledRatio ||
    fingerRatio(landmarks, 12, 10) >= config.curledRatio ||
    fingerRatio(landmarks, 16, 14) >= config.curledRatio ||
    fingerRatio(landmarks, 20, 18) >= config.curledRatio
  ) {
    return false;
  }

  const thumbLen = dist2D(landmarks[4], landmarks[2]);
  if (thumbLen <= config.sidewaysThumbMinRatio * handSize) return false;

  const dx = Math.abs(landmarks[4].x - landmarks[2].x);
  const dy = Math.abs(landmarks[4].y - landmarks[2].y);
  return dx > 1e-6 && dy <= config.sidewaysThumbMaxSlope * dx;
}

interface HoldTracker {
  step(poseActive: boolean, dt: number, nowMs: number): { progress: number; fired: boolean };
  reset(): void;
}

function createHoldTracker(config: ModeSwitchConfig): HoldTracker {
  let holding = false;
  let heldMs = 0;
  let lastPoseMs: number | null = null;
  let inDropout = false;
  let decayStartMs = 0;
  let decayEndMs = 0;
  let decayFromProgress = 0;

  function reset(): void {
    holding = false;
    heldMs = 0;
    lastPoseMs = null;
    inDropout = false;
    decayStartMs = 0;
    decayEndMs = 0;
    decayFromProgress = 0;
  }

  function step(poseActive: boolean, dt: number, nowMs: number): { progress: number; fired: boolean } {
    if (poseActive) {
      decayFromProgress = 0;
      if (!holding) {
        holding = true;
        heldMs = 0;
      } else if (inDropout) {
        inDropout = false;
      } else {
        heldMs += dt;
      }
      lastPoseMs = nowMs;

      if (heldMs >= config.holdMs) {
        return { progress: 1, fired: true };
      }
      return { progress: Math.min(1, heldMs / config.holdMs), fired: false };
    }

    if (holding && lastPoseMs !== null) {
      inDropout = true;
      const lostDuration = Math.max(0, nowMs - lastPoseMs);
      if (lostDuration <= config.dropoutToleranceMs) {
        return { progress: Math.min(1, heldMs / config.holdMs), fired: false };
      }

      decayFromProgress = Math.min(1, heldMs / config.holdMs);
      decayStartMs = lastPoseMs + config.dropoutToleranceMs;
      decayEndMs = Math.max(decayStartMs, lastPoseMs + config.decayMs);
      holding = false;
      heldMs = 0;
      lastPoseMs = null;
      inDropout = false;
    }

    if (decayFromProgress > 0) {
      if (nowMs >= decayEndMs || decayEndMs <= decayStartMs) {
        decayFromProgress = 0;
        return { progress: 0, fired: false };
      }
      const t = (nowMs - decayStartMs) / (decayEndMs - decayStartMs);
      const progress = Math.max(0, decayFromProgress * (1 - t));
      if (progress <= 0) {
        decayFromProgress = 0;
      }
      return { progress, fired: false };
    }

    return { progress: 0, fired: false };
  }

  return { step, reset };
}

/**
 * Creates the mode switch detector running SHAKA (cycle) and SIDEWAYS_THUMB (idle)
 * with a shared lockout/re-arm per STATE_MACHINE.md v20.
 */
export function createModeSwitchDetector(
  overrides: Partial<ModeSwitchConfig> = {},
): ModeSwitchDetector {
  const config: ModeSwitchConfig = {
    ...DEFAULT_MODE_SWITCH_CONFIG,
    ...overrides,
  };

  const shakaTracker = createHoldTracker(config);
  const sidewaysTracker = createHoldTracker(config);

  let prevTimestampMs: number | null = null;
  let lockedOut = false;
  let lockoutUntilMs = 0;
  let releasedMs = 0;
  let lastKind: ModeSwitchKind = "cycle";

  function reset(): void {
    prevTimestampMs = null;
    shakaTracker.reset();
    sidewaysTracker.reset();
    lockedOut = false;
    lockoutUntilMs = 0;
    releasedMs = 0;
    lastKind = "cycle";
  }

  function process(landmarks: Landmarks21 | null, nowMs: number): ModeSwitchDetection {
    const dt = prevTimestampMs === null ? 0 : Math.max(0, nowMs - prevTimestampMs);
    prevTimestampMs = nowMs;

    const hand =
      landmarks !== null && landmarks.length >= 10
        ? { x: landmarks[9].x, y: landmarks[9].y }
        : null;
    const shaka = landmarks !== null && isShakaPose(landmarks, config);
    const sideways = landmarks !== null && isSidewaysThumbPose(landmarks, config);

    if (lockedOut) {
      if (shaka || sideways) {
        releasedMs = 0;
      } else {
        releasedMs += dt;
      }
      if (nowMs >= lockoutUntilMs && releasedMs >= config.releaseRequiredMs) {
        lockedOut = false;
        releasedMs = 0;
      } else {
        return { progress: 0, fired: false, kind: lastKind, hand };
      }
    }

    const shakaRes = shakaTracker.step(shaka, dt, nowMs);
    const sidewaysRes = sidewaysTracker.step(sideways, dt, nowMs);

    if (shakaRes.fired || sidewaysRes.fired) {
      const kind: ModeSwitchKind = sidewaysRes.fired ? "idle" : "cycle";
      lastKind = kind;
      lockedOut = true;
      lockoutUntilMs = nowMs + config.lockoutMs;
      releasedMs = 0;
      shakaTracker.reset();
      sidewaysTracker.reset();
      return { progress: 1, fired: true, kind, hand };
    }

    if (sidewaysRes.progress > shakaRes.progress) {
      lastKind = "idle";
      return { progress: sidewaysRes.progress, fired: false, kind: "idle", hand };
    }
    if (shakaRes.progress > 0) {
      lastKind = "cycle";
      return { progress: shakaRes.progress, fired: false, kind: "cycle", hand };
    }

    return { progress: 0, fired: false, kind: lastKind, hand };
  }

  return { process, reset };
}
