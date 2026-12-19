import { describe, expect, it } from "vitest";
import type { Landmarks21, Point3 } from "../contracts/gestures";
import {
  DEFAULT_ONE_EURO_CONFIG,
  LandmarkOneEuroFilter,
  OneEuroFilter,
} from "./oneEuro";

function makeLandmarks(x: number, y: number, z = 0): Landmarks21 {
  return Array.from({ length: 21 }, (_, idx) => ({
    x: x + idx * 0.001,
    y: y + idx * 0.001,
    z: z + idx * 0.001,
  }));
}

describe("OneEuroFilter (1D)", () => {
  it("uses frozen default thresholds from STATE_MACHINE.md", () => {
    expect(DEFAULT_ONE_EURO_CONFIG).toEqual({
      minCutoff: 1.2,
      beta: 0.02,
      dCutoff: 1.0,
      resetAfterMs: 300,
    });
  });

  it("returns the exact input on the first sample", () => {
    const f = new OneEuroFilter();
    expect(f.filter(0.42, 1000)).toBe(0.42);
  });

  it("computes the exact One-Euro formula on subsequent samples", () => {
    const f = new OneEuroFilter({ minCutoff: 1.2, beta: 0.02, dCutoff: 1.0 });
    const t0 = 1000;
    const t1 = 1033;
    const te = (t1 - t0) / 1000;
    const x0 = 0.2;
    const x1 = 0.5;

    expect(f.filter(x0, t0)).toBe(x0);

    const tauD = 1 / (2 * Math.PI * 1.0);
    const alphaD = 1 / (1 + tauD / te);
    const dx = (x1 - x0) / te;
    const edx = alphaD * dx; // edxPrev starts at 0

    const cutoff = 1.2 + 0.02 * Math.abs(edx);
    const tau = 1 / (2 * Math.PI * cutoff);
    const alpha = 1 / (1 + tau / te);
    const expected = alpha * x1 + (1 - alpha) * x0;

    expect(f.filter(x1, t1)).toBeCloseTo(expected, 10);
  });

  it("dampens high-frequency jitter around a steady mean", () => {
    const f = new OneEuroFilter();
    let maxDev = 0;
    for (let i = 0; i < 60; i++) {
      const noisy = 0.5 + (i % 2 === 0 ? 0.05 : -0.05);
      const out = f.filter(noisy, i * 33);
      if (i > 10) {
        maxDev = Math.max(maxDev, Math.abs(out - 0.5));
      }
    }
    expect(maxDev).toBeLessThan(0.02);
  });

  it("handles zero or negative dt without producing NaN", () => {
    const f = new OneEuroFilter();
    expect(f.filter(0.3, 1000)).toBe(0.3);
    const sameTs = f.filter(0.8, 1000);
    expect(Number.isFinite(sameTs)).toBe(true);
    expect(sameTs).toBe(0.3);
    const backTs = f.filter(0.9, 990);
    expect(Number.isFinite(backTs)).toBe(true);
    expect(backTs).toBe(0.3);
  });
});

describe("LandmarkOneEuroFilter (21 landmarks x 3 axes)", () => {
  it("filters all 21 landmarks across x, y, and z independently", () => {
    const filter = new LandmarkOneEuroFilter();
    const frame0 = makeLandmarks(0.2, 0.3, 0.1);
    const frame1 = makeLandmarks(0.6, 0.7, -0.2);

    const out0 = filter.filter(frame0, 0);
    expect(out0).toHaveLength(21);
    expect(out0![0]).toEqual(frame0[0]);
    expect(out0![20]).toEqual(frame0[20]);

    const out1 = filter.filter(frame1, 33);
    expect(out1).toHaveLength(21);
    // Filtered value lies strictly between frame0 and frame1 on every axis
    const p0: Point3 = frame0[0];
    const p1: Point3 = frame1[0];
    const r1: Point3 = out1![0];
    expect(r1.x).toBeGreaterThan(p0.x);
    expect(r1.x).toBeLessThan(p1.x);
    expect(r1.y).toBeGreaterThan(p0.y);
    expect(r1.y).toBeLessThan(p1.y);
    expect(r1.z).toBeLessThan(p0.z);
    expect(r1.z).toBeGreaterThan(p1.z);
  });

  it("resets after hand loss > 300ms so next frame has no stale lag", () => {
    const filter = new LandmarkOneEuroFilter();
    const initial = makeLandmarks(0.1, 0.1, 0.0);
    const jumped = makeLandmarks(0.8, 0.8, 0.0);

    filter.filter(initial, 1000);
    expect(filter.filter(null, 1100)).toBeNull();
    expect(filter.filter(null, 1301)).toBeNull();

    // Hand returns after >300ms loss (1334 - 1000 = 334 > 300)
    const afterLoss = filter.filter(jumped, 1334);
    expect(afterLoss).not.toBeNull();
    expect(afterLoss![0].x).toBeCloseTo(jumped[0].x, 10);
    expect(afterLoss![0].y).toBeCloseTo(jumped[0].y, 10);
  });

  it("does NOT reset when hand loss is <= 300ms", () => {
    const filter = new LandmarkOneEuroFilter();
    const initial = makeLandmarks(0.1, 0.1, 0.0);
    const moved = makeLandmarks(0.8, 0.8, 0.0);

    filter.filter(initial, 1000);
    expect(filter.filter(null, 1100)).toBeNull();

    // Hand returns within 300ms (1300 - 1000 = 300 <= 300)
    const afterBriefLoss = filter.filter(moved, 1300);
    expect(afterBriefLoss).not.toBeNull();
    // Should still smooth from initial, not jump straight to moved
    expect(afterBriefLoss![0].x).toBeLessThan(moved[0].x);
    expect(afterBriefLoss![0].x).toBeGreaterThan(initial[0].x);
  });
});
