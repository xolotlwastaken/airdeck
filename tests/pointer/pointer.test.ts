import { describe, expect, it } from "vitest";
import type { PointerUpdate } from "../../src/contracts/gestures";
import { createPointerEngine } from "../../src/vision/pointer";
import {
  createPointerFistFrame,
  createPointerFrame,
  generateNoisyStillHoverSequence,
  generatePointerClickSequence,
  generatePointerDragSequence,
  generatePointerHoverSequence,
} from "../helpers/pointer-synthetic";

function mapCameraToScreen(camX: number, camY: number): { x: number; y: number } {
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return {
    x: clamp((camX - 0.12) / (0.88 - 0.12)),
    y: clamp((camY - 0.10) / (0.60 - 0.10)),
  };
}

describe("Pointer Engine (createPointerEngine)", () => {
  describe("active region mapping and clamping", () => {
    it("maps camera corners [0.12..0.88] x [0.10..0.60] linearly to screen [0..1] x [0..1]", () => {
      const corners = [
        { camX: 0.12, camY: 0.10, expectedX: 0, expectedY: 0 },
        { camX: 0.88, camY: 0.10, expectedX: 1, expectedY: 0 },
        { camX: 0.12, camY: 0.60, expectedX: 0, expectedY: 1 },
        { camX: 0.88, camY: 0.60, expectedX: 1, expectedY: 1 },
        { camX: 0.50, camY: 0.35, expectedX: 0.5, expectedY: 0.5 },
      ];

      for (const c of corners) {
        const engine = createPointerEngine();
        const frame = createPointerFrame({ tipX: c.camX, tipY: c.camY, pinchRatio: 0.55 });
        const res = engine.process(frame, 100);
        expect(res.update).not.toBeNull();
        expect(res.update!.active).toBe(true);
        expect(res.update!.x).toBeCloseTo(c.expectedX, 2);
        expect(res.update!.y).toBeCloseTo(c.expectedY, 2);
      }
    });

    it("snaps within 0.025 of 0 or 1 with 0.04 hysteresis and keeps PointerUpdate and move command identical", () => {
      const engine = createPointerEngine({
        smoothing: 0,
        filterMinCutoff: 1000,
        filterBeta: 0,
        deadbandSpeed: 0,
        deadbandDistance: 0,
        accelGainMax: 0,
      });
      const toCamX = (sx: number) => 0.12 + sx * 0.76;
      const toCamY = (sy: number) => 0.10 + sy * 0.50;

      // Start at interior (0.5, 0.5)
      engine.process(createPointerFrame({ tipX: toCamX(0.5), tipY: toCamY(0.5), pinchRatio: 0.55 }), 0);

      // Move within 0.025 of 0 on X and 1 on Y -> snaps to (0, 1)
      const snapped = engine.process(
        createPointerFrame({ tipX: toCamX(0.02), tipY: toCamY(0.98), pinchRatio: 0.55 }),
        50,
      );
      expect(snapped.update?.x).toBe(0);
      expect(snapped.update?.y).toBe(1);
      expect(snapped.commands).toContainEqual({ type: "move", x: 0, y: 1 });

      // Move to 0.04 / 0.96 (boundary of hysteresis) -> remains snapped to (0, 1)
      const stay = engine.process(
        createPointerFrame({ tipX: toCamX(0.04), tipY: toCamY(0.96), pinchRatio: 0.55 }),
        100,
      );
      expect(stay.update?.x).toBe(0);
      expect(stay.update?.y).toBe(1);
      expect(stay.commands.filter((c) => c.type === "move")).toEqual([]);

      // Move past 0.04 hysteresis -> unsnaps and move command matches update
      const leave = engine.process(
        createPointerFrame({ tipX: toCamX(0.045), tipY: toCamY(0.955), pinchRatio: 0.55 }),
        150,
      );
      expect(leave.update!.x).toBeGreaterThan(0.04);
      expect(leave.update!.y).toBeLessThan(0.96);
      expect(leave.commands).toContainEqual({
        type: "move",
        x: leave.update!.x,
        y: leave.update!.y,
      });
    });

    it("clamps out-of-region fingertip coordinates to [0, 1]", () => {
      const outOfBounds = [
        { camX: 0.05, camY: 0.05, wristY: 0.35, expectedX: 0, expectedY: 0 },
        { camX: 0.95, camY: 0.70, wristY: 0.95, expectedX: 1, expectedY: 1 },
      ];

      for (const c of outOfBounds) {
        const engine = createPointerEngine();
        const frame = createPointerFrame({
          tipX: c.camX,
          tipY: c.camY,
          wristY: c.wristY,
          pinchRatio: 0.55,
        });
        const res = engine.process(frame, 100);
        expect(res.update).not.toBeNull();
        expect(res.update!.x).toBeCloseTo(c.expectedX, 4);
        expect(res.update!.y).toBeCloseTo(c.expectedY, 4);
      }
    });
  });

  describe("One-Euro smoothing", () => {
    it("reduces high-frequency jitter compared to raw mapped fingertip positions", () => {
      const engine = createPointerEngine();
      const frames = generatePointerHoverSequence({
        startX: 0.5,
        startY: 0.35,
        startMs: 0,
        durationMs: 1200,
        stepMs: 33,
        jitterAmplitude: 0.005,
        seed: 123,
      });

      const rawErrors: number[] = [];
      const smoothErrors: number[] = [];

      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        const res = engine.process(f.landmarks, f.nowMs);
        if (i === 0) continue; // skip initialization frame
        const raw = mapCameraToScreen(f.landmarks![8].x, f.landmarks![8].y);
        rawErrors.push(Math.hypot(raw.x - 0.5, raw.y - 0.5));
        expect(res.update).not.toBeNull();
        smoothErrors.push(Math.hypot(res.update!.x - 0.5, res.update!.y - 0.5));
      }

      const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
      expect(mean(smoothErrors)).toBeLessThan(mean(rawErrors) * 0.7);
    });
  });

  describe("click freeze (80ms history buffer)", () => {
    it("freezes cursor at ~80ms-earlier position on pinch enter to prevent click jump", () => {
      const engine = createPointerEngine();
      const frames = generatePointerClickSequence({
        tipX: 0.5,
        tipY: 0.35,
        startMs: 0,
        hoverMs: 250,
        pressMs: 120,
        releaseMs: 100,
        stepMs: 33,
        driftXOnPress: 0.076, // +0.10 in screen X right before/on pinch enter
        driftYOnPress: 0.05, // +0.10 in screen Y right before/on pinch enter
      });

      let downSeen = false;
      const moveDuringPress: Array<{ x: number; y: number }> = [];
      let pressUpdate: PointerUpdate | null = null;

      for (const f of frames) {
        const res = engine.process(f.landmarks, f.nowMs);
        for (const cmd of res.commands) {
          if (cmd.type === "button" && cmd.action === "down") {
            downSeen = true;
            pressUpdate = res.update;
          } else if (cmd.type === "move" && downSeen && res.update?.phase === "pressed") {
            moveDuringPress.push({ x: cmd.x, y: cmd.y });
          } else if (cmd.type === "button" && cmd.action === "up") {
            downSeen = false;
          }
        }
      }

      expect(pressUpdate).not.toBeNull();
      // Should freeze near the pre-drift position (0.5, 0.5), NOT jumped to (0.6, 0.6)
      expect(pressUpdate!.x).toBeLessThan(0.54);
      expect(pressUpdate!.y).toBeLessThan(0.54);
      expect(moveDuringPress).toHaveLength(0);
    });
  });

  describe("click vs drag state transitions", () => {
    it("emits left down + up for pinch held < 300ms and respects pinch exit hysteresis (> 0.40)", () => {
      const engine = createPointerEngine();

      // Settle hover
      for (let t = 0; t <= 132; t += 33) {
        const r = engine.process(createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.55 }), t);
        expect(r.update?.phase).toBe("hover");
      }

      // Pinch enter (< 0.28)
      const enterRes = engine.process(
        createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.15 }),
        165,
      );
      expect(enterRes.update?.phase).toBe("pressed");
      expect(enterRes.commands).toContainEqual({ type: "button", button: "left", action: "down" });

      // In hysteresis band (0.34 is between 0.28 and 0.40) at < 300ms -> stays pressed, no up
      const hystRes = engine.process(
        createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.34 }),
        264,
      );
      expect(hystRes.update?.phase).toBe("pressed");
      expect(hystRes.commands.filter((c) => c.type === "button")).toHaveLength(0);

      // Pinch exit (> 0.40) at 132ms elapsed (< 300ms) -> emits up, returns to hover
      const exitRes = engine.process(
        createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.50 }),
        297,
      );
      expect(exitRes.update?.phase).toBe("hover");
      expect(exitRes.commands).toContainEqual({ type: "button", button: "left", action: "up" });
    });

    it("transitions to dragging at >= 300ms, gates moves by 0.004 threshold, and emits up on release", () => {
      const engine = createPointerEngine();
      const frames = generatePointerDragSequence({
        startX: 0.325, // screen x = 0.25
        startY: 0.2875, // screen y = 0.25
        endX: 0.675, // screen x = 0.75
        endY: 0.5625, // screen y = 0.75
        startMs: 0,
        hoverMs: 150,
        holdBeforeDragMs: 330,
        dragMs: 700,
        releaseMs: 100,
        stepMs: 33,
      });

      const phasesSeen = new Set<string>();
      const buttonEvents: Array<{ action: "down" | "up"; nowMs: number }> = [];
      const dragMoves: Array<{ x: number; y: number }> = [];

      for (const f of frames) {
        const res = engine.process(f.landmarks, f.nowMs);
        if (res.update) phasesSeen.add(res.update.phase);
        for (const cmd of res.commands) {
          if (cmd.type === "button") {
            buttonEvents.push({ action: cmd.action, nowMs: f.nowMs });
          } else if (cmd.type === "move" && res.update?.phase === "dragging") {
            dragMoves.push({ x: cmd.x, y: cmd.y });
          }
        }
      }

      expect(phasesSeen.has("hover")).toBe(true);
      expect(phasesSeen.has("pressed")).toBe(true);
      expect(phasesSeen.has("dragging")).toBe(true);
      expect(buttonEvents.map((e) => e.action)).toEqual(["down", "up"]);
      expect(buttonEvents[1].nowMs - buttonEvents[0].nowMs).toBeGreaterThanOrEqual(300);
      expect(dragMoves.length).toBeGreaterThan(2);
      const lastMove = dragMoves[dragMoves.length - 1];
      expect(lastMove.x).toBeGreaterThan(0.6);
      expect(lastMove.y).toBeGreaterThan(0.6);
    });

    it("does not emit drag moves until movement exceeds 0.004 screen-normalized threshold", () => {
      const engine = createPointerEngine();
      // Hover then enter pinch at (0.5, 0.425) -> screen (0.5, 0.5)
      for (let t = 0; t <= 132; t += 33) {
        engine.process(createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.55 }), t);
      }
      engine.process(createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.15 }), 165);

      // Hold past 300ms
      let lastRes = engine.process(createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.15 }), 495);
      expect(lastRes.update?.phase).toBe("dragging");

      // Tiny sub-threshold jitter (~0.0015 in screen space < 0.004)
      lastRes = engine.process(createPointerFrame({ tipX: 0.501, tipY: 0.4255, pinchRatio: 0.15 }), 528);
      expect(lastRes.commands.filter((c) => c.type === "move")).toHaveLength(0);

      // Clear movement well above 0.004 threshold -> emits move
      lastRes = engine.process(createPointerFrame({ tipX: 0.55, tipY: 0.47, pinchRatio: 0.15 }), 561);
      expect(lastRes.commands.some((c) => c.type === "move")).toBe(true);
    });
  });

  describe("hand-lost safety", () => {
    it("emits safety button up and sets active=false, phase=hover if hand is lost > 600ms while pressed", () => {
      const engine = createPointerEngine();

      for (let t = 0; t <= 132; t += 33) {
        engine.process(createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.55 }), t);
      }
      const downRes = engine.process(
        createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.15 }),
        165,
      );
      expect(downRes.commands).toContainEqual({ type: "button", button: "left", action: "down" });

      // Hand lost for <= 600ms should coast and NOT emit safety up
      const briefLoss = engine.process(null, 500);
      expect(briefLoss.update?.active).toBe(true);
      expect(briefLoss.update?.tracking).toBe("coasting");
      expect(briefLoss.commands.filter((c) => c.type === "button" && c.action === "up")).toHaveLength(0);

      // Hand lost > 600ms (165 + 605 = 770ms)
      const safetyRes = engine.process(null, 770);
      expect(safetyRes.commands).toContainEqual({ type: "button", button: "left", action: "up" });
      expect(safetyRes.update?.active).toBe(false);
      expect(safetyRes.update?.phase).toBe("hover");

      // Subsequent null frames should not emit duplicate up
      const afterRes = engine.process(null, 803);
      expect(afterRes.commands.filter((c) => c.type === "button")).toHaveLength(0);
    });
  });

  describe("pose & wrist guards", () => {
    it("ignores fist pose and does not emit move or button commands", () => {
      const engine = createPointerEngine();
      const fist = createPointerFistFrame();

      const res = engine.process(fist, 100);
      expect(res.commands).toHaveLength(0);
      if (res.update !== null) {
        expect(res.update.active).toBe(false);
      }
    });

    it("accepts hands with wrist.y < 0.97 and ignores hands with wrist.y >= 0.97", () => {
      const engine = createPointerEngine();
      const allowedLowHand = createPointerFrame({ tipX: 0.5, tipY: 0.35, wristY: 0.95, pinchRatio: 0.55 });
      const okRes = engine.process(allowedLowHand, 50);
      expect(okRes.update?.active).toBe(true);
      expect(okRes.update?.tracking).toBe("live");

      engine.reset();
      const lowHand = createPointerFrame({ tipX: 0.5, tipY: 0.35, wristY: 0.97, pinchRatio: 0.55 });
      const res = engine.process(lowHand, 100);
      expect(res.commands).toHaveLength(0);
      if (res.update !== null) {
        expect(res.update.active).toBe(false);
      }
    });
  });

  describe("move throttling (<= 60Hz and >= 1px)", () => {
    it("throttles pointer_move commands to <= 60Hz when frames arrive at 200Hz", () => {
      const engine = createPointerEngine();
      const moveTimestamps: number[] = [];

      // 200Hz frames (every 5ms) moving steadily across screen
      for (let t = 0; t <= 200; t += 5) {
        const progress = t / 200;
        const tipX = 0.25 + progress * 0.5;
        const tipY = 0.25 + progress * 0.35;
        const res = engine.process(createPointerFrame({ tipX, tipY, pinchRatio: 0.55 }), t);
        if (res.commands.some((c) => c.type === "move")) {
          moveTimestamps.push(t);
        }
      }

      // Over 200ms at <= 60Hz (min interval ~16.67ms), at most 13 moves should fire
      expect(moveTimestamps.length).toBeGreaterThan(3);
      expect(moveTimestamps.length).toBeLessThanOrEqual(13);
      for (let i = 1; i < moveTimestamps.length; i++) {
        expect(moveTimestamps[i] - moveTimestamps[i - 1]).toBeGreaterThanOrEqual(16);
      }
    });

    it("suppresses redundant pointer_move commands when fingertip is stationary (< 1px)", () => {
      const engine = createPointerEngine();
      let moveCount = 0;

      for (let t = 0; t <= 330; t += 33) {
        const res = engine.process(createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.55 }), t);
        moveCount += res.commands.filter((c) => c.type === "move").length;
      }

      // Stationary hand should emit at most the initial move (1), not 11 identical moves
      expect(moveCount).toBeLessThanOrEqual(1);
    });
  });

  describe("Pointer Mode v2 integration", () => {
    it("achieves < 1.5px std-dev at 1920px under sigma=0.002 still-hand noise at s=0.5", () => {
      const engine = createPointerEngine({ smoothing: 0.5 });
      const frames = generateNoisyStillHoverSequence({
        tipX: 0.5,
        tipY: 0.425,
        sigma: 0.002,
        durationMs: 2000,
        stepMs: 1000 / 60,
        seed: 77,
      });

      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < frames.length; i++) {
        const res = engine.process(frames[i].landmarks, frames[i].nowMs, {
          confidence: frames[i].confidence,
        });
        if (i >= 30 && res.update) {
          xs.push(res.update.x);
          ys.push(res.update.y);
        }
      }

      const stdDev = (arr: number[]) => {
        const m = arr.reduce((a, b) => a + b, 0) / arr.length;
        return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
      };

      expect(stdDev(xs) * 1920).toBeLessThan(1.5);
      expect(stdDev(ys) * 1920).toBeLessThan(1.5);
    });

    it("preserves drag across brief tracking dropout and releases after 600ms", () => {
      const engine = createPointerEngine();
      // Hover + pinch + hold > 300ms
      for (let t = 0; t <= 99; t += 33) {
        engine.process(createPointerFrame({ tipX: 0.4, tipY: 0.425, pinchRatio: 0.55 }), t);
      }
      engine.process(createPointerFrame({ tipX: 0.4, tipY: 0.425, pinchRatio: 0.15 }), 132);
      engine.process(createPointerFrame({ tipX: 0.4, tipY: 0.425, pinchRatio: 0.15 }), 450);

      // Move during drag
      const dragFrame = engine.process(
        createPointerFrame({ tipX: 0.5, tipY: 0.425, pinchRatio: 0.15 }),
        483,
      );
      expect(dragFrame.update?.phase).toBe("dragging");

      // Drop out for 150ms: still coasting & dragging, no up
      const coast = engine.process(null, 633);
      expect(coast.update?.active).toBe(true);
      expect(coast.update?.tracking).toBe("coasting");
      expect(coast.update?.phase).toBe("dragging");
      expect(coast.commands.some((c) => c.type === "button" && c.action === "up")).toBe(false);

      // Reacquire at 650ms: still dragging, live
      const reacquire = engine.process(
        createPointerFrame({ tipX: 0.55, tipY: 0.425, pinchRatio: 0.15 }),
        650,
      );
      expect(reacquire.update?.active).toBe(true);
      expect(reacquire.update?.tracking).toBe("live");
      expect(reacquire.update?.phase).toBe("dragging");

      // Now lose hand for > 600ms (650 + 601 = 1251) -> safety up & active=false
      const expired = engine.process(null, 1251);
      expect(expired.update?.active).toBe(false);
      expect(expired.update?.phase).toBe("hover");
      expect(expired.commands).toContainEqual({ type: "button", button: "left", action: "up" });
    });
  });
});
