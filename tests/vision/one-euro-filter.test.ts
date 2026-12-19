import { describe, expect, it } from "vitest";
import {
  DEFAULT_ONE_EURO_CONFIG,
  LandmarkOneEuroFilter,
  OneEuroFilter,
} from "../../src/vision/oneEuro";
import { addJitter, createOpenPalmFrame, createPrng } from "../helpers/synthetic";

function variance(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
}

function meanAbsStep(values: number[]): number {
  let sum = 0;
  for (let i = 1; i < values.length; i++) {
    sum += Math.abs(values[i] - values[i - 1]);
  }
  return sum / Math.max(1, values.length - 1);
}

describe("One-Euro filter (STATE_MACHINE.md spec)", () => {
  it("uses exact frozen defaults from STATE_MACHINE.md", () => {
    expect(DEFAULT_ONE_EURO_CONFIG.minCutoff).toBe(1.2);
    expect(DEFAULT_ONE_EURO_CONFIG.beta).toBe(0.02);
    expect(DEFAULT_ONE_EURO_CONFIG.dCutoff).toBe(1.0);
    expect(DEFAULT_ONE_EURO_CONFIG.resetAfterMs).toBe(300);
  });

  it("significantly reduces high-frequency jitter on a stationary 1D signal", () => {
    const filter = new OneEuroFilter();
    const rand = createPrng(777);
    const raw: number[] = [];
    const filtered: number[] = [];

    for (let i = 0; i < 60; i++) {
      const t = i * 34; // ~29.4 FPS
      const sample = 0.5 + (rand() * 2 - 1) * 0.03;
      raw.push(sample);
      filtered.push(filter.filter(sample, t));
    }

    // Discard first 3 warmup samples when measuring steady-state noise attenuation
    const rawTail = raw.slice(3);
    const filteredTail = filtered.slice(3);

    expect(variance(filteredTail)).toBeLessThan(variance(rawTail) * 0.35);
    expect(meanAbsStep(filteredTail)).toBeLessThan(meanAbsStep(rawTail) * 0.45);
  });

  it("reduces 3D jitter across all 21 landmarks on synthetic frames", () => {
    const lmFilter = new LandmarkOneEuroFilter();
    const base = createOpenPalmFrame({ wristX: 0.5, wristY: 0.55 });
    const rawIndexX: number[] = [];
    const filteredIndexX: number[] = [];
    const rawIndexY: number[] = [];
    const filteredIndexY: number[] = [];

    for (let i = 0; i < 50; i++) {
      const t = i * 34;
      const noisy = addJitter(base, { amplitude: 0.02, seed: 900 + i });
      const out = lmFilter.filter(noisy, t);
      expect(out).not.toBeNull();
      rawIndexX.push(noisy[8].x);
      filteredIndexX.push(out![8].x);
      rawIndexY.push(noisy[8].y);
      filteredIndexY.push(out![8].y);
    }

    expect(variance(filteredIndexX.slice(3))).toBeLessThan(variance(rawIndexX.slice(3)) * 0.4);
    expect(variance(filteredIndexY.slice(3))).toBeLessThan(variance(rawIndexY.slice(3)) * 0.4);
  });

  it("resets on hand loss > 300ms and preserves continuity for gaps <= 300ms", () => {
    const lmFilter = new LandmarkOneEuroFilter();
    const posA = createOpenPalmFrame({ wristX: 0.25, wristY: 0.55 });
    const posB = createOpenPalmFrame({ wristX: 0.75, wristY: 0.55 });

    // Prime at posA
    lmFilter.filter(posA, 0);
    lmFilter.filter(posA, 34);

    // Brief loss (200ms <= 300ms) -> should NOT reset; posB is smoothed toward posA
    expect(lmFilter.filter(null, 150)).toBeNull();
    const afterShortGap = lmFilter.filter(posB, 234)!;
    expect(afterShortGap[0].x).toBeLessThan(0.75);
    expect(afterShortGap[0].x).toBeGreaterThan(0.25);

    // Long hand loss (> 300ms since lastSeenMs=234 -> 600ms is 366ms gap) -> MUST reset
    expect(lmFilter.filter(null, 550)).toBeNull();
    const afterLongGap = lmFilter.filter(posA, 600)!;
    expect(afterLongGap[0].x).toBeCloseTo(posA[0].x, 6);
    expect(afterLongGap[0].y).toBeCloseTo(posA[0].y, 6);
  });
});
