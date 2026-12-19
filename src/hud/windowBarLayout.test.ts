import { describe, expect, it } from "vitest";
import {
  BAR_X_MAX,
  BAR_X_MIN,
  BAR_Y_MAX,
  BAR_Y_MIN,
  barCardRect,
  barContainerRect,
} from "./windowBarLayout";

describe("windowBarLayout", () => {
  it("exports exact normalized bar bounds matching Window Mode v4/v5 spec", () => {
    expect(BAR_X_MIN).toBe(0.15);
    expect(BAR_X_MAX).toBe(0.85);
    expect(BAR_Y_MIN).toBe(0.02);
    expect(BAR_Y_MAX).toBe(0.12);
  });

  it("places a single card across x in [0.15, 0.85] and y in [0.02, 0.12]", () => {
    const rect = barCardRect(0, 1, 1000, 800);
    expect(rect.x).toBeCloseTo(150, 5);
    expect(rect.y).toBeCloseTo(16, 5);
    expect(rect.w).toBeCloseTo(700, 5);
    expect(rect.h).toBeCloseTo(80, 5);
    expect(rect.x + rect.w).toBeCloseTo(850, 5);
    expect(rect.y + rect.h).toBeCloseTo(96, 5);
  });

  it("distributes n cards evenly across x in [0.15, 0.85] with small gaps and y in [0.02, 0.12]", () => {
    const screenW = 1440;
    const screenH = 900;
    for (const count of [2, 4, 9]) {
      const rects = Array.from({ length: count }, (_, i) =>
        barCardRect(i, count, screenW, screenH),
      );

      expect(rects[0].x).toBeCloseTo(0.15 * screenW, 5);
      const last = rects[count - 1];
      expect(last.x + last.w).toBeCloseTo(0.85 * screenW, 5);

      for (const r of rects) {
        expect(r.w).toBeCloseTo(rects[0].w, 5);
        expect(r.w).toBeGreaterThan(0);
        expect(r.y).toBeCloseTo(0.02 * screenH, 5);
        expect(r.h).toBeCloseTo(0.10 * screenH, 5);
        expect(r.y + r.h).toBeCloseTo(0.12 * screenH, 5);
      }

      for (let i = 1; i < count; i++) {
        const gap = rects[i].x - (rects[i - 1].x + rects[i - 1].w);
        expect(gap).toBeGreaterThan(0);
        expect(gap).toBeLessThanOrEqual(12);
        const firstGap = rects[1].x - (rects[0].x + rects[0].w);
        expect(gap).toBeCloseTo(firstGap, 5);
      }
    }
  });

  it("computes barContainerRect enclosing the [0.15, 0.85] x [0.02, 0.12] card area with chevron space", () => {
    const container = barContainerRect(1000, 800);
    expect(container.x).toBeLessThan(150);
    expect(container.y).toBeLessThanOrEqual(16);
    expect(container.x + container.w).toBeGreaterThan(850);
    expect(container.y + container.h).toBeGreaterThanOrEqual(96);
  });
});
