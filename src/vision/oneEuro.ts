import type { Landmarks21, Point3 } from "../contracts/gestures";

export interface OneEuroConfig {
  /** Minimum cutoff frequency in Hz (STATE_MACHINE.md: 1.2). */
  minCutoff: number;
  /** Speed coefficient (STATE_MACHINE.md: 0.02). */
  beta: number;
  /** Derivative cutoff frequency in Hz (STATE_MACHINE.md: 1.0). */
  dCutoff: number;
  /** Reset filter state if hand loss / gap exceeds this duration in ms (STATE_MACHINE.md: 300). */
  resetAfterMs: number;
}

export const DEFAULT_ONE_EURO_CONFIG: Readonly<OneEuroConfig> = Object.freeze({
  minCutoff: 1.2,
  beta: 0.02,
  dCutoff: 1.0,
  resetAfterMs: 300,
});

function smoothingAlpha(cutoffHz: number, teSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / teSec);
}

/**
 * Pure 1D One-Euro low-pass filter (no internal clocks; timestamps passed explicitly).
 */
export class OneEuroFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;

  private xPrev: number | null = null;
  private edxPrev = 0;
  private lastTimestampMs: number | null = null;

  constructor(config: Partial<Omit<OneEuroConfig, "resetAfterMs">> = {}) {
    this.minCutoff = config.minCutoff ?? DEFAULT_ONE_EURO_CONFIG.minCutoff;
    this.beta = config.beta ?? DEFAULT_ONE_EURO_CONFIG.beta;
    this.dCutoff = config.dCutoff ?? DEFAULT_ONE_EURO_CONFIG.dCutoff;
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

interface AxisFilters {
  x: OneEuroFilter;
  y: OneEuroFilter;
  z: OneEuroFilter;
}

const LANDMARK_COUNT = 21;

/**
 * Applies independent One-Euro filters to all 21 hand landmarks across x, y, and z.
 * Automatically resets when hand loss or frame gap exceeds `resetAfterMs` (300ms).
 */
export class LandmarkOneEuroFilter {
  private readonly resetAfterMs: number;
  private readonly filters: AxisFilters[];
  private lastSeenMs: number | null = null;

  constructor(config: Partial<OneEuroConfig> = {}) {
    const merged: OneEuroConfig = { ...DEFAULT_ONE_EURO_CONFIG, ...config };
    this.resetAfterMs = merged.resetAfterMs;
    this.filters = Array.from({ length: LANDMARK_COUNT }, () => ({
      x: new OneEuroFilter(merged),
      y: new OneEuroFilter(merged),
      z: new OneEuroFilter(merged),
    }));
  }

  filter(landmarks: Landmarks21 | null, timestampMs: number): Landmarks21 | null {
    if (landmarks === null || landmarks.length !== LANDMARK_COUNT) {
      if (this.lastSeenMs !== null && timestampMs - this.lastSeenMs > this.resetAfterMs) {
        this.reset();
      }
      return null;
    }

    if (this.lastSeenMs !== null && timestampMs - this.lastSeenMs > this.resetAfterMs) {
      this.reset();
    }

    const out: Point3[] = new Array(LANDMARK_COUNT);
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      const lm = landmarks[i];
      const f = this.filters[i];
      out[i] = {
        x: f.x.filter(lm.x, timestampMs),
        y: f.y.filter(lm.y, timestampMs),
        z: f.z.filter(lm.z, timestampMs),
      };
    }

    this.lastSeenMs = timestampMs;
    return out;
  }

  reset(): void {
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      this.filters[i].x.reset();
      this.filters[i].y.reset();
      this.filters[i].z.reset();
    }
    this.lastSeenMs = null;
  }
}
