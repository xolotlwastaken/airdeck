import { describe, expect, it } from "vitest";
import type { WindowCommand, WindowUpdate } from "../../src/contracts/gestures";
import { createWindowModeEngine } from "../../src/vision/windowMode";
import {
  createWindowLandmarks,
  generateBellSwipeSequence,
  generateHandLossGap,
  generateMoveSequence,
  generatePoseSequence,
  generateVerticalSwipeSequence,
  type WindowFrame,
} from "../helpers/window-synthetic";

function runFrames(
  engine: ReturnType<typeof createWindowModeEngine>,
  frames: WindowFrame[],
): { updates: WindowUpdate[]; commands: WindowCommand[] } {
  const updates: WindowUpdate[] = [];
  const commands: WindowCommand[] = [];
  for (const f of frames) {
    const res = engine.process(f.landmarks, f.nowMs);
    if (res.update) updates.push(res.update);
    commands.push(...res.commands);
  }
  return { updates, commands };
}

function camXForNorm(xNorm: number): number {
  return 0.15 + xNorm * (0.85 - 0.15);
}

function camYForNorm(yNorm: number): number {
  return 0.12 + yNorm * (0.75 - 0.12);
}

describe("Window Mode Engine (createWindowModeEngine)", () => {
  describe("Window Mode v6 selecting phase: TWO_FINGERS 250ms open, discrete swipe, release-to-select, cancel, lockout", () => {
    it("opens selecting after 250ms TWO_FINGERS (together or apart, thumb ignored) with startIndex min(1, n-1) and refresh_windows", () => {
      // n = 4, fingers together -> startIndex = min(1, 3) = 1
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      const before250 = runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          fingerSpread: "together",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 204, // < 250ms
          stepMs: 34,
        }),
      );
      expect(before250.updates.every((u) => u.phase === "idle")).toBe(true);
      expect(before250.updates.every((u) => (u.cursor ?? null) === null)).toBe(true);
      expect(before250.commands.filter((c) => c.type === "refresh_windows")).toHaveLength(0);

      const at250 = runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          fingerSpread: "together",
          x: 0.5,
          y: 0.45,
          startMs: 238,
          durationMs: 68, // crosses 250ms
          stepMs: 34,
        }),
      );
      const last = at250.updates[at250.updates.length - 1];
      expect(last.phase).toBe("selecting");
      expect(last.selectedIndex).toBe(1);
      expect(last.windowCount).toBe(4);
      expect(last.cursor ?? null).toBeNull();
      expect(last.progress).toBe(0);
      expect(at250.commands.filter((c) => c.type === "refresh_windows")).toHaveLength(1);

      // Fingers apart + thumb extended also opens selecting
      const apartEngine = createWindowModeEngine();
      apartEngine.setWindowCount(4);
      const apartRes = runFrames(
        apartEngine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          fingerSpread: "apart",
          thumbExtended: true,
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );
      expect(apartRes.updates[apartRes.updates.length - 1].phase).toBe("selecting");
      expect(apartRes.updates[apartRes.updates.length - 1].selectedIndex).toBe(1);

      // n = 1 -> startIndex = min(1, 0) = 0
      const single = createWindowModeEngine();
      single.setWindowCount(1);
      const singleRes = runFrames(
        single,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          fingerSpread: "together",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );
      expect(singleRes.updates[singleRes.updates.length - 1].phase).toBe("selecting");
      expect(singleRes.updates[singleRes.updates.length - 1].selectedIndex).toBe(0);
    });

    it("does not enter selecting when ring or pinky is extended, or for single index finger", () => {
      const invalidCases = [
        { fingerRatios: { middle: 0.85 } }, // single index finger
        { fingerRatios: { pinky: 1.2 } }, // index + middle + pinky
        { fingerRatios: { ring: 1.2, pinky: 1.2 } }, // 4 fingers
      ];
      for (const c of invalidCases) {
        const engine = createWindowModeEngine();
        engine.setWindowCount(4);
        const { updates, commands } = runFrames(
          engine,
          generatePoseSequence({
            pose: "TWO_FINGERS",
            fingerRatios: c.fingerRatios,
            x: 0.5,
            y: 0.45,
            startMs: 0,
            durationMs: 500,
            stepMs: 34,
          }),
        );
        expect(updates.every((u) => u.phase !== "selecting")).toBe(true);
        expect(commands.filter((cmd) => cmd.type === "refresh_windows")).toHaveLength(0);
      }

      // Ring extended (THREE_FINGERS) opens desktop, never selecting or launcher
      const threeEngine = createWindowModeEngine();
      threeEngine.setWindowCount(4);
      const threeRes = runFrames(
        threeEngine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 350,
          stepMs: 34,
        }),
      );
      expect(threeRes.updates[threeRes.updates.length - 1].phase).toBe("desktop");
      expect(threeRes.updates.some((u) => u.phase === "selecting")).toBe(false);
      expect(threeRes.updates.some((u) => u.phase === "launcher")).toBe(false);
      expect(threeRes.commands.some((c) => c.type === "launch")).toBe(false);
    });

    it("steps once on a single discrete swipe (0.15+ at >0.9/s), ignores vertical motion, and clamps [0, n-1]", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at index 1

      // Open selecting at x = 0.4
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          fingerSpread: "together",
          x: 0.4,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // Fast vertical swipe (dy = -0.25 in 136ms) -> ignored in window switcher, stays at 1
      const vertRes = runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.4,
          startY: 0.45,
          endX: 0.4,
          endY: 0.2,
          startMs: 314,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(vertRes.updates[vertRes.updates.length - 1].selectedIndex).toBe(1);

      // Single swipe right: +0.18 in 136ms (~1.32/s) -> exactly +1 step to index 2
      runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.4,
          startY: 0.2,
          endX: 0.58,
          endY: 0.2,
          startMs: 484,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      const settle1 = runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.58,
          y: 0.2,
          startMs: 654,
          durationMs: 200,
          stepMs: 34,
        }),
      );
      expect(settle1.updates[settle1.updates.length - 1].selectedIndex).toBe(2);

      // Wait > 800ms and settle, then swipe right again -> steps to 3
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.58,
          y: 0.2,
          startMs: 888,
          durationMs: 700,
          stepMs: 34,
        }),
      );
      runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.58,
          startY: 0.2,
          endX: 0.76,
          endY: 0.2,
          startMs: 1622,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(
        runFrames(
          engine,
          generatePoseSequence({
            pose: "TWO_FINGERS",
            x: 0.76,
            y: 0.2,
            startMs: 1792,
            durationMs: 102,
            stepMs: 34,
          }),
        ).updates.at(-1)!.selectedIndex,
      ).toBe(3);

      // Wait > 800ms, swipe right again past max -> clamps at 3 (no wrap)
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.76,
          y: 0.2,
          startMs: 1928,
          durationMs: 850,
          stepMs: 34,
        }),
      );
      const clampRight = runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.76,
          startY: 0.2,
          endX: 0.94,
          endY: 0.2,
          startMs: 2812,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(clampRight.updates.at(-1)!.selectedIndex).toBe(3);

      // Swipe left 4 times with > 850ms settling between each -> reaches 0 and clamps at 0
      let t = 2982;
      let x = 0.94;
      for (let i = 0; i < 4; i++) {
        runFrames(
          engine,
          generatePoseSequence({
            pose: "TWO_FINGERS",
            x,
            y: 0.2,
            startMs: t,
            durationMs: 900,
            stepMs: 34,
          }),
        );
        t += 934;
        const nextX = Math.max(0.05, x - 0.18);
        runFrames(
          engine,
          generateMoveSequence({
            pose: "TWO_FINGERS",
            startX: x,
            startY: 0.2,
            endX: nextX,
            endY: 0.2,
            startMs: t,
            durationMs: 136,
            stepMs: 34,
          }),
        );
        t += 170;
        x = nextX;
      }
      const finalSettle = runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x,
          y: 0.2,
          startMs: t,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(finalSettle.updates.at(-1)!.selectedIndex).toBe(0);
    });

    it("ignores return stroke on out-and-back swipe within 600ms (exactly one step)", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at 1

      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.55,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // Outward swipe left (-0.18 in 136ms) -> steps to 0
      const outRes = runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.55,
          startY: 0.45,
          endX: 0.37,
          endY: 0.45,
          startMs: 314,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(outRes.updates.at(-1)!.selectedIndex).toBe(0);

      // Brief pause (102ms) then return stroke right (+0.18 in 136ms, total < 600ms) -> ignored!
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.37,
          y: 0.45,
          startMs: 484,
          durationMs: 102,
          stepMs: 34,
        }),
      );
      const returnRes = runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.37,
          startY: 0.45,
          endX: 0.55,
          endY: 0.45,
          startMs: 620,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      const afterReturn = runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.55,
          y: 0.45,
          startMs: 790,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(returnRes.updates.every((u) => u.selectedIndex === 0)).toBe(true);
      expect(afterReturn.updates.every((u) => u.selectedIndex === 0)).toBe(true);
    });

    it("steps again on a deliberate second swipe after >800ms and settling", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at 1

      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.55,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // First swipe left -> index 0
      runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.55,
          startY: 0.45,
          endX: 0.37,
          endY: 0.45,
          startMs: 314,
          durationMs: 136,
          stepMs: 34,
        }),
      );

      // Settle still for 900ms (> 800ms return-stroke guard, > 450ms disarm, > 150ms low speed)
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.37,
          y: 0.45,
          startMs: 484,
          durationMs: 900,
          stepMs: 34,
        }),
      );

      // Deliberate second swipe right -> steps back to index 1
      runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.37,
          startY: 0.45,
          endX: 0.55,
          endY: 0.45,
          startMs: 1418,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      const settle2 = runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.55,
          y: 0.45,
          startMs: 1588,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(settle2.updates.at(-1)!.selectedIndex).toBe(1);
    });

    it("never steps on slow drift", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at 1

      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.3,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // Slow drift: +0.30 over 1500ms (0.20/s << 0.9/s) -> must stay at index 1
      const drift = runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.3,
          startY: 0.45,
          endX: 0.6,
          endY: 0.45,
          startMs: 314,
          durationMs: 1500,
          stepMs: 34,
        }),
      );
      expect(drift.updates.every((u) => u.selectedIndex === 1)).toBe(true);
    });

    it("has no dwell commit (progress stays 0), and commits focus on release when selectedIndex != 0", () => {
      for (const releasePose of ["FIST", "OPEN_PALM", "NEUTRAL"] as const) {
        const engine = createWindowModeEngine();
        engine.setWindowCount(4); // starts at 1

        runFrames(
          engine,
          generatePoseSequence({
            pose: "TWO_FINGERS",
            x: 0.4,
            y: 0.45,
            startMs: 0,
            durationMs: 280,
            stepMs: 34,
          }),
        );

        // Hold still for 1500ms -> no dwell commit, progress stays 0
        const hold = runFrames(
          engine,
          generatePoseSequence({
            pose: "TWO_FINGERS",
            x: 0.4,
            y: 0.45,
            startMs: 314,
            durationMs: 1500,
            stepMs: 34,
          }),
        );
        expect(hold.commands.filter((c) => c.type === "focus")).toHaveLength(0);
        expect(hold.updates.every((u) => u.phase === "selecting" && u.progress === 0)).toBe(true);

        // Release by lowering fingers to releasePose (>= 3 frames & >= 80ms) -> commits focus { index: 1 }
        const rel = runFrames(
          engine,
          generatePoseSequence({
            pose: releasePose,
            x: 0.4,
            y: 0.45,
            startMs: 1848,
            durationMs: 170,
            stepMs: 34,
          }),
        );
        expect(rel.commands.filter((c) => c.type === "focus")).toEqual([{ type: "focus", index: 1 }]);
        expect(rel.updates.at(-1)!.phase).toBe("idle");
      }
    });

    it("cancels with no command when released at selectedIndex === 0", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at 1

      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.55,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // Swipe left to index 0
      runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.55,
          startY: 0.45,
          endX: 0.37,
          endY: 0.45,
          startMs: 314,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.37,
          y: 0.45,
          startMs: 484,
          durationMs: 102,
          stepMs: 34,
        }),
      );

      // Release at index 0 -> idle, no focus command
      const rel = runFrames(
        engine,
        generatePoseSequence({
          pose: "NEUTRAL",
          x: 0.37,
          y: 0.45,
          startMs: 620,
          durationMs: 170,
          stepMs: 34,
        }),
      );
      expect(rel.updates.at(-1)!.phase).toBe("idle");
      expect(rel.commands.filter((c) => c.type === "focus")).toHaveLength(0);
    });

    it("commits on hand loss >= 400ms, does not commit on < 400ms re-acquire, and cancels silently on > 3s loss", () => {
      // < 400ms gap + re-acquire -> stays selecting, no commit
      const engine1 = createWindowModeEngine();
      engine1.setWindowCount(4);
      runFrames(
        engine1,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );
      const shortGap = runFrames(
        engine1,
        generateHandLossGap({ startMs: 314, durationMs: 272, stepMs: 34 }),
      );
      expect(shortGap.commands.filter((c) => c.type === "focus")).toHaveLength(0);
      const reacquire = runFrames(
        engine1,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 620,
          durationMs: 102,
          stepMs: 34,
        }),
      );
      expect(reacquire.updates.at(-1)!.phase).toBe("selecting");
      expect(reacquire.commands.filter((c) => c.type === "focus")).toHaveLength(0);

      // >= 400ms gap -> commits focus { index: 1 }
      const longGap = runFrames(
        engine1,
        generateHandLossGap({ startMs: 756, durationMs: 476, stepMs: 34 }),
      );
      expect(longGap.commands.filter((c) => c.type === "focus")).toEqual([{ type: "focus", index: 1 }]);
      expect(longGap.updates.at(-1)!.phase).toBe("idle");

      // Hand lost > 3s with selectedIndex === 0 -> cancels silently
      const engine2 = createWindowModeEngine();
      engine2.setWindowCount(1); // starts at 0
      runFrames(
        engine2,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );
      const lost3s = runFrames(
        engine2,
        generateHandLossGap({ startMs: 314, durationMs: 3200, stepMs: 34 }),
      );
      expect(lost3s.updates.at(-1)!.phase).toBe("idle");
      expect(lost3s.updates.at(-1)!.tracking).toBe("lost");
      expect(lost3s.commands.filter((c) => c.type === "focus")).toHaveLength(0);
    });

    it("enforces 700ms lockout after release (blocks immediate FIST close and immediate reopen)", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // Release into FIST and hold FIST for 700ms -> commits focus once, must NOT trigger close
      const releaseToFist = runFrames(
        engine,
        generatePoseSequence({
          pose: "FIST",
          x: 0.5,
          y: 0.45,
          startMs: 314,
          durationMs: 700,
          stepMs: 34,
        }),
      );
      expect(releaseToFist.commands.filter((c) => c.type === "focus")).toEqual([
        { type: "focus", index: 1 },
      ]);
      expect(releaseToFist.commands.filter((c) => c.type === "close")).toHaveLength(0);
      expect(releaseToFist.updates.every((u) => u.phase !== "confirm_close")).toBe(true);

      // Immediate TWO_FINGERS during lockout also cannot reopen; after lockout expires, TWO_FINGERS reopens
      const engine2 = createWindowModeEngine();
      engine2.setWindowCount(4);
      runFrames(
        engine2,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );
      runFrames(
        engine2,
        generatePoseSequence({
          pose: "NEUTRAL",
          x: 0.5,
          y: 0.45,
          startMs: 314,
          durationMs: 170,
          stepMs: 34,
        }),
      );
      // During 700ms lockout -> stays idle
      const duringLock = runFrames(
        engine2,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 518,
          durationMs: 300,
          stepMs: 34,
        }),
      );
      expect(duringLock.updates.every((u) => u.phase === "idle")).toBe(true);

      // Wait past 700ms lockout, then hold TWO_FINGERS >= 250ms -> reopens
      runFrames(
        engine2,
        generatePoseSequence({
          pose: "NEUTRAL",
          x: 0.5,
          y: 0.45,
          startMs: 852,
          durationMs: 400,
          stepMs: 34,
        }),
      );
      const reopen = runFrames(
        engine2,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 1286,
          durationMs: 280,
          stepMs: 34,
        }),
      );
      expect(reopen.updates.at(-1)!.phase).toBe("selecting");
    });
  });

  describe("coasting and smooth reacquire", () => {
    it("reacquires after short hand loss (<400ms) with 80ms blend and no sudden position jump", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(6);

      const enter = generatePoseSequence({
        pose: "TWO_FINGERS",
        x: 0.25,
        y: 0.45,
        startMs: 0,
        durationMs: 300,
        stepMs: 34,
      });
      const enterRes = runFrames(engine, enter);
      const preLossHandX = enterRes.updates[enterRes.updates.length - 1].hand!.x;
      expect(enterRes.updates[enterRes.updates.length - 1].phase).toBe("selecting");

      const gap = generateHandLossGap({ startMs: 334, durationMs: 240, stepMs: 34 });
      const gapRes = runFrames(engine, gap);
      expect(gapRes.updates.every((u) => u.tracking === "coasting")).toBe(true);
      expect(gapRes.updates.every((u) => u.phase === "selecting")).toBe(true);

      const targetX = 0.85;
      const firstReacquire = engine.process(
        createWindowLandmarks({ pose: "TWO_FINGERS", x: targetX, y: 0.45 }),
        608,
      );
      expect(firstReacquire.update?.tracking).toBe("live");
      expect(firstReacquire.update?.phase).toBe("selecting");
      expect(firstReacquire.update!.hand!.x).toBeLessThan((preLossHandX + targetX) / 2);

      const settle = generatePoseSequence({
        pose: "TWO_FINGERS",
        x: targetX,
        y: 0.45,
        startMs: 642,
        durationMs: 170,
        stepMs: 34,
      });
      const settleRes = runFrames(engine, settle);
      const finalHandX = settleRes.updates[settleRes.updates.length - 1].hand!.x;
      expect(finalHandX).toBeGreaterThan(preLossHandX + 0.2);
    });
  });

  describe("grabbing phase (PINCH drag + v7 3x3 snap grid)", () => {
    it("emits drag_begin on pinch, throttles drag_move <= 30Hz, and maps all 9 grid cells at pinch release", () => {
      const snapCases: Array<{
        screenX: number;
        screenY: number;
        expectedSnap:
          | "top-left"
          | "top"
          | "top-right"
          | "left"
          | "right"
          | "bottom-left"
          | "bottom"
          | "bottom-right"
          | null;
      }> = [
        { screenX: 0.15, screenY: 0.15, expectedSnap: "top-left" },
        { screenX: 0.5, screenY: 0.15, expectedSnap: "top" },
        { screenX: 0.85, screenY: 0.15, expectedSnap: "top-right" },
        { screenX: 0.15, screenY: 0.5, expectedSnap: "left" },
        { screenX: 0.5, screenY: 0.5, expectedSnap: "maximize" }, // centre = maximize
        { screenX: 0.85, screenY: 0.5, expectedSnap: "right" },
        { screenX: 0.15, screenY: 0.85, expectedSnap: "bottom-left" },
        { screenX: 0.5, screenY: 0.85, expectedSnap: "bottom" },
        { screenX: 0.85, screenY: 0.85, expectedSnap: "bottom-right" },
      ];

      for (const sc of snapCases) {
        const engine = createWindowModeEngine();
        const endX = camXForNorm(sc.screenX);
        const endY = camYForNorm(sc.screenY);

        // 1. Pinch enter (hold >= 250ms after 3-frame pose stability -> 350ms total)
        const enter = generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.15,
          x: camXForNorm(0.5),
          y: camYForNorm(0.5),
          startMs: 0,
          durationMs: 350,
          stepMs: 34,
        });
        const enterRes = runFrames(engine, enter);
        expect(enterRes.commands.some((c) => c.type === "drag_begin")).toBe(true);
        expect(enterRes.updates[enterRes.updates.length - 1].phase).toBe("grabbing");

        // 2. Move at 100Hz (10ms step) to target position to verify 30Hz throttle
        const moveFrames = generateMoveSequence({
          pose: "PINCH",
          pinchRatio: 0.32, // inside hysteresis (<= 0.40)
          startX: camXForNorm(0.5),
          startY: camYForNorm(0.5),
          endX,
          endY,
          startMs: 374,
          durationMs: 350,
          stepMs: 10,
        });
        const moveTimes: number[] = [];
        for (const f of moveFrames) {
          const r = engine.process(f.landmarks, f.nowMs);
          for (const c of r.commands) {
            if (c.type === "drag_move") moveTimes.push(f.nowMs);
          }
        }
        for (let i = 1; i < moveTimes.length; i++) {
          expect(moveTimes[i] - moveTimes[i - 1]).toBeGreaterThanOrEqual(33);
        }

        // Hold at target >= 200ms so One-Euro settles and 120ms zone stability passes
        const settle = generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.32,
          x: endX,
          y: endY,
          startMs: 750,
          durationMs: 250,
          stepMs: 34,
        });
        const settleRes = runFrames(engine, settle);
        expect(settleRes.updates[settleRes.updates.length - 1].snapZone).toBe(sc.expectedSnap);

        // 3. Release pinch (> 0.40)
        const release = generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.52,
          x: endX,
          y: endY,
          startMs: 1020,
          durationMs: 100,
          stepMs: 34,
        });
        const relRes = runFrames(engine, release);
        const endCmd = relRes.commands.find((c) => c.type === "drag_end");
        expect(endCmd).toEqual({ type: "drag_end", snap: sc.expectedSnap });
      }
    });

    it("requires 120ms zone stability before snapZone changes (ignores boundary flicker)", () => {
      const engine = createWindowModeEngine();
      // Enter pinch in left cell (0.15, 0.5) and hold >= 250ms confirm + >= 120ms so snapZone becomes "left"
      runFrames(
        engine,
        generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.15,
          x: camXForNorm(0.15),
          y: camYForNorm(0.5),
          startMs: 0,
          durationMs: 350,
          stepMs: 34,
        }),
      );
      const checkLeft = runFrames(
        engine,
        generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.32,
          x: camXForNorm(0.15),
          y: camYForNorm(0.5),
          startMs: 374,
          durationMs: 170,
          stepMs: 34,
        }),
      );
      expect(checkLeft.updates.at(-1)!.snapZone).toBe("left");

      // Flicker briefly (< 120ms, e.g. 68ms) into top-left (0.15, 0.15) then back to left
      const flicker = runFrames(
        engine,
        generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.32,
          x: camXForNorm(0.15),
          y: camYForNorm(0.15),
          startMs: 544,
          durationMs: 68,
          stepMs: 34,
        }),
      );
      expect(flicker.updates.every((u) => u.snapZone === "left")).toBe(true);

      const backToLeft = runFrames(
        engine,
        generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.32,
          x: camXForNorm(0.15),
          y: camYForNorm(0.5),
          startMs: 646,
          durationMs: 68,
          stepMs: 34,
        }),
      );
      expect(backToLeft.updates.every((u) => u.snapZone === "left")).toBe(true);

      // Now hold in top-left for >= 200ms (accounts for One-Euro settle + 120ms stability) -> changes to "top-left"
      const stableTopLeft = runFrames(
        engine,
        generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.32,
          x: camXForNorm(0.15),
          y: camYForNorm(0.15),
          startMs: 748,
          durationMs: 300,
          stepMs: 34,
        }),
      );
      expect(stableTopLeft.updates.at(-1)!.snapZone).toBe("top-left");
    });

    it("on hand loss mid-grab (>500ms), releases with last stable zone if stable >= 300ms, else null", () => {
      // Case A: zone stable >= 300ms before hand loss -> drag_end with that zone
      const engineA = createWindowModeEngine();
      runFrames(
        engineA,
        generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.15,
          x: camXForNorm(0.15),
          y: camYForNorm(0.5),
          startMs: 0,
          durationMs: 850, // > 340ms confirm + 120ms + 300ms in "left"
          stepMs: 34,
        }),
      );
      const lossA = runFrames(
        engineA,
        generateHandLossGap({ startMs: 884, durationMs: 600, stepMs: 34 }),
      );
      expect(lossA.commands).toContainEqual({ type: "drag_end", snap: "left" });

      // Case B: entered new zone ("top-left") and lost hand within < 300ms of the new zone -> drag_end{snap: null}
      const engineB = createWindowModeEngine();
      runFrames(
        engineB,
        generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.15,
          x: camXForNorm(0.15),
          y: camYForNorm(0.5),
          startMs: 0,
          durationMs: 600, // stable in "left" after grab confirm
          stepMs: 34,
        }),
      );
      // Move to "top-left" and hold just long enough to cross 120ms stability, but < 300ms
      const moveToTopLeft = runFrames(
        engineB,
        generatePoseSequence({
          pose: "PINCH",
          pinchRatio: 0.32,
          x: camXForNorm(0.15),
          y: camYForNorm(0.15),
          startMs: 612,
          durationMs: 204,
          stepMs: 34,
        }),
      );
      expect(moveToTopLeft.updates.at(-1)!.snapZone).toBe("top-left");
      const lossB = runFrames(
        engineB,
        generateHandLossGap({ startMs: 850, durationMs: 600, stepMs: 34 }),
      );
      expect(lossB.commands).toContainEqual({ type: "drag_end", snap: null });
    });

    it("emits drag_begin without index when PINCH enters from idle", () => {
      const engine = createWindowModeEngine();
      const pinch = generatePoseSequence({
        pose: "PINCH",
        pinchRatio: 0.15,
        x: 0.5,
        y: 0.45,
        startMs: 0,
        durationMs: 360,
        stepMs: 34,
      });
      const res = runFrames(engine, pinch);
      const begin = res.commands.find((c) => c.type === "drag_begin");
      expect(begin).toBeDefined();
      expect((begin as { type: "drag_begin"; index?: number }).index).toBeUndefined();
    });

    it("emits focus{selectedIndex} then drag_begin{index: selectedIndex} when PINCH enters from selecting, and no further focus on release", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at selectedIndex = 1

      const select = generatePoseSequence({
        pose: "TWO_FINGERS",
        x: camXForNorm(0.85),
        y: 0.45,
        startMs: 0,
        durationMs: 280,
        stepMs: 34,
      });
      const sRes = runFrames(engine, select);
      expect(sRes.updates[sRes.updates.length - 1].phase).toBe("selecting");
      expect(sRes.updates[sRes.updates.length - 1].selectedIndex).toBe(1);

      const pinch = generatePoseSequence({
        pose: "PINCH",
        pinchRatio: 0.15,
        x: camXForNorm(0.85),
        y: 0.45,
        startMs: 314,
        durationMs: 300,
        stepMs: 34,
      });
      const pRes = runFrames(engine, pinch);
      expect(pRes.updates[pRes.updates.length - 1].phase).toBe("grabbing");
      const relevant = pRes.commands.filter((c) => c.type === "focus" || c.type === "drag_begin");
      expect(relevant).toEqual([
        { type: "focus", index: 1 },
        { type: "drag_begin", index: 1 },
      ]);

      // Release pinch -> drag_end only, no further focus
      const release = generatePoseSequence({
        pose: "PINCH",
        pinchRatio: 0.52,
        x: camXForNorm(0.85),
        y: 0.45,
        startMs: 620,
        durationMs: 136,
        stepMs: 34,
      });
      const relRes = runFrames(engine, release);
      expect(relRes.commands.some((c) => c.type === "drag_end")).toBe(true);
      expect(relRes.commands.filter((c) => c.type === "focus")).toHaveLength(0);
    });

    it("emits drag_end{snap: null} after 500ms hand loss while grabbing", () => {
      const engine = createWindowModeEngine();
      const enter = generatePoseSequence({
        pose: "PINCH",
        pinchRatio: 0.15,
        x: 0.1,
        y: 0.45,
        startMs: 0,
        durationMs: 360,
        stepMs: 34,
      });
      runFrames(engine, enter);

      // 400ms gap -> still coasting, no drag_end yet
      const shortGap = generateHandLossGap({ startMs: 374, durationMs: 400, stepMs: 34 });
      const shortRes = runFrames(engine, shortGap);
      expect(shortRes.commands.some((c) => c.type === "drag_end")).toBe(false);

      // Past 500ms -> emits drag_end{snap: null}
      const restGap = generateHandLossGap({ startMs: 808, durationMs: 200, stepMs: 34 });
      const restRes = runFrames(engine, restGap);
      expect(restRes.commands).toContainEqual({ type: "drag_end", snap: null });
    });
  });

  describe("confirm_close (FIST 1200ms)", () => {
    it("emits close only after 1200ms FIST hold (not at 700ms or 1100ms) and enforces 2000ms lockout", () => {
      const engine = createWindowModeEngine();
      const at700 = runFrames(
        engine,
        generatePoseSequence({
          pose: "FIST",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 714,
          stepMs: 34,
        }),
      );
      expect(at700.commands.filter((c) => c.type === "close")).toHaveLength(0);
      expect(at700.updates.at(-1)!.phase).toBe("confirm_close");

      const at1100 = runFrames(
        engine,
        generatePoseSequence({
          pose: "FIST",
          x: 0.5,
          y: 0.45,
          startMs: 748,
          durationMs: 374, // reaches 1122ms total
          stepMs: 34,
        }),
      );
      expect(at1100.commands.filter((c) => c.type === "close")).toHaveLength(0);

      const past1200 = runFrames(
        engine,
        generatePoseSequence({
          pose: "FIST",
          x: 0.5,
          y: 0.45,
          startMs: 1156,
          durationMs: 250, // crosses 1200ms hold
          stepMs: 34,
        }),
      );
      expect(past1200.commands.filter((c) => c.type === "close")).toHaveLength(1);

      // During 2000ms lockout, THUMB_UP must not commit
      const duringLockout = generatePoseSequence({
        pose: "THUMB_UP",
        x: 0.5,
        y: 0.45,
        startMs: 1500,
        durationMs: 1100,
        stepMs: 34,
      });
      const lockRes = runFrames(engine, duringLockout);
      expect(lockRes.commands.filter((c) => c.type === "new_window")).toHaveLength(0);

      // After 2000ms lockout expires, THUMB_UP works again (needs 900ms hold)
      const afterLockout = generatePoseSequence({
        pose: "THUMB_UP",
        x: 0.5,
        y: 0.45,
        startMs: 3600,
        durationMs: 1100,
        stepMs: 34,
      });
      const afterRes = runFrames(engine, afterLockout);
      expect(afterRes.commands.filter((c) => c.type === "new_window")).toHaveLength(1);
    });

    it("cancels confirm_close instantly when hand opens (>= 2 fingers extended)", () => {
      const engine = createWindowModeEngine();
      const fist = generatePoseSequence({
        pose: "FIST",
        x: 0.5,
        y: 0.45,
        startMs: 0,
        durationMs: 450,
        stepMs: 34,
      });
      const fRes = runFrames(engine, fist);
      expect(fRes.updates[fRes.updates.length - 1].phase).toBe("confirm_close");

      // Open hand (OPEN_PALM) for >= 4 stable frames cancels confirm_close
      const open = generatePoseSequence({
        pose: "OPEN_PALM",
        x: 0.5,
        y: 0.45,
        startMs: 500,
        durationMs: 140,
        stepMs: 34,
      });
      const openRes = runFrames(engine, open);
      expect(openRes.updates[openRes.updates.length - 1].phase).toBe("idle");
      expect(openRes.commands.filter((c) => c.type === "close")).toHaveLength(0);
    });
  });

  describe("new_window (THUMB_UP 900ms)", () => {
    it("emits new_window only after 900ms THUMB_UP hold (not at 500ms/800ms) and enforces 1500ms lockout", () => {
      const engine = createWindowModeEngine();
      const at500 = runFrames(
        engine,
        generatePoseSequence({
          pose: "THUMB_UP",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 510,
          stepMs: 34,
        }),
      );
      expect(at500.commands.filter((c) => c.type === "new_window")).toHaveLength(0);

      const at800 = runFrames(
        engine,
        generatePoseSequence({
          pose: "THUMB_UP",
          x: 0.5,
          y: 0.45,
          startMs: 544,
          durationMs: 272, // reaches 816ms
          stepMs: 34,
        }),
      );
      expect(at800.commands.filter((c) => c.type === "new_window")).toHaveLength(0);

      const past900 = runFrames(
        engine,
        generatePoseSequence({
          pose: "THUMB_UP",
          x: 0.5,
          y: 0.45,
          startMs: 850,
          durationMs: 250, // crosses 900ms
          stepMs: 34,
        }),
      );
      expect(past900.commands.filter((c) => c.type === "new_window")).toHaveLength(1);

      // Within 1500ms lockout, should not trigger again
      const again = generatePoseSequence({
        pose: "THUMB_UP",
        x: 0.5,
        y: 0.45,
        startMs: 1200,
        durationMs: 1000,
        stepMs: 34,
      });
      const againRes = runFrames(engine, again);
      expect(againRes.commands.filter((c) => c.type === "new_window")).toHaveLength(0);
    });
  });

  describe("Window Mode v7 desktop switch (THREE_FINGERS 250ms, discrete x-swipe, 800ms cooldown, release-to-idle)", () => {
    it("opens desktop phase after 250ms THREE_FINGERS with no command, and never enters launcher or emits launch", () => {
      const engine = createWindowModeEngine();

      const before = runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 204,
          stepMs: 34,
        }),
      );
      expect(before.updates.every((u) => u.phase === "idle")).toBe(true);
      expect(before.commands).toHaveLength(0);

      const open = runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 238,
          durationMs: 68,
          stepMs: 34,
        }),
      );
      expect(open.updates.at(-1)!.phase).toBe("desktop");
      expect(open.updates.some((u) => u.phase === "launcher")).toBe(false);
      expect(open.commands).toHaveLength(0);
    });

    it("emits switch_desktop right on swipe right and switch_desktop left on swipe left, ignoring vertical motion", () => {
      const engine = createWindowModeEngine();
      runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.4,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // Vertical swipe ignored
      const vert = runFrames(
        engine,
        generateMoveSequence({
          pose: "THREE_FINGERS",
          startX: 0.4,
          startY: 0.45,
          endX: 0.4,
          endY: 0.2,
          startMs: 314,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(vert.commands).toHaveLength(0);

      // Swipe right -> switch_desktop right exactly once
      const rightSwipe = runFrames(
        engine,
        generateMoveSequence({
          pose: "THREE_FINGERS",
          startX: 0.4,
          startY: 0.2,
          endX: 0.6,
          endY: 0.2,
          startMs: 484,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      const rightSettle = runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.6,
          y: 0.2,
          startMs: 654,
          durationMs: 200,
          stepMs: 34,
        }),
      );
      const rightCmds = [...rightSwipe.commands, ...rightSettle.commands];
      expect(rightCmds).toEqual([{ type: "switch_desktop", direction: "right" }]);

      // Wait > 800ms cooldown and settle, then swipe left -> switch_desktop left exactly once
      runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.6,
          y: 0.2,
          startMs: 888,
          durationMs: 800,
          stepMs: 34,
        }),
      );
      const leftSwipe = runFrames(
        engine,
        generateMoveSequence({
          pose: "THREE_FINGERS",
          startX: 0.6,
          startY: 0.2,
          endX: 0.4,
          endY: 0.2,
          startMs: 1722,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      const leftSettle = runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.4,
          y: 0.2,
          startMs: 1892,
          durationMs: 200,
          stepMs: 34,
        }),
      );
      const leftCmds = [...leftSwipe.commands, ...leftSettle.commands];
      expect(leftCmds).toEqual([{ type: "switch_desktop", direction: "left" }]);
    });

    it("emits only one switch_desktop on an out-and-back swipe and enforces 800ms cooldown", () => {
      const engine = createWindowModeEngine();
      runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.4,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // Out-and-back: swipe right then immediately return left within 500ms
      const out = runFrames(
        engine,
        generateMoveSequence({
          pose: "THREE_FINGERS",
          startX: 0.4,
          startY: 0.45,
          endX: 0.6,
          endY: 0.45,
          startMs: 314,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      const back = runFrames(
        engine,
        generateMoveSequence({
          pose: "THREE_FINGERS",
          startX: 0.6,
          startY: 0.45,
          endX: 0.4,
          endY: 0.45,
          startMs: 484,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      const allOutBack = [...out.commands, ...back.commands];
      expect(allOutBack).toEqual([{ type: "switch_desktop", direction: "right" }]);

      // Same-direction swipe within 800ms cooldown (at ~750ms, after disarm 450ms) is ignored
      runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.4,
          y: 0.45,
          startMs: 654,
          durationMs: 250,
          stepMs: 34,
        }),
      );
      const tooSoon = runFrames(
        engine,
        generateMoveSequence({
          pose: "THREE_FINGERS",
          startX: 0.4,
          startY: 0.45,
          endX: 0.6,
          endY: 0.45,
          startMs: 938,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(tooSoon.commands).toHaveLength(0);

      // After 800ms cooldown expires (from ~450ms -> >1250ms) and settled, swipe right works again
      runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.6,
          y: 0.45,
          startMs: 1108,
          durationMs: 400,
          stepMs: 34,
        }),
      );
      const afterCooldown = runFrames(
        engine,
        generateMoveSequence({
          pose: "THREE_FINGERS",
          startX: 0.6,
          startY: 0.45,
          endX: 0.8,
          endY: 0.45,
          startMs: 1542,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(afterCooldown.commands).toEqual([{ type: "switch_desktop", direction: "right" }]);
    });

    it("returns to idle with no command on release and enforces 700ms lockout", () => {
      const engine = createWindowModeEngine();
      runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // Release into FIST and hold 700ms -> returns to idle with no command, and 700ms lockout blocks immediate close/reopen
      const release = runFrames(
        engine,
        generatePoseSequence({
          pose: "FIST",
          x: 0.5,
          y: 0.45,
          startMs: 314,
          durationMs: 700,
          stepMs: 34,
        }),
      );
      expect(release.updates.at(-1)!.phase).toBe("idle");
      expect(release.commands.filter((c) => c.type === "switch_desktop")).toHaveLength(0);
      expect(release.commands.filter((c) => c.type === "launch")).toHaveLength(0);
      expect(release.commands.filter((c) => c.type === "close")).toHaveLength(0);

      // After 700ms lockout expires, THREE_FINGERS reopens desktop
      runFrames(
        engine,
        generatePoseSequence({
          pose: "NEUTRAL",
          x: 0.5,
          y: 0.45,
          startMs: 1048,
          durationMs: 170,
          stepMs: 34,
        }),
      );
      const reopen = runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 1252,
          durationMs: 280,
          stepMs: 34,
        }),
      );
      expect(reopen.updates.at(-1)!.phase).toBe("desktop");
    });
  });

  describe("mission_control (OPEN_PALM swipe up/down + 1200ms cooldown)", () => {
    it("emits mission_control{all} on swipe up and mission_control{app} on swipe down with 1200ms cooldown", () => {
      const engine = createWindowModeEngine();

      const swipeUp = generateVerticalSwipeSequence({
        direction: "up",
        pose: "OPEN_PALM",
        startMs: 0,
        stepMs: 34,
        frameCount: 8,
        velocityScreensPerSec: 2.0,
      });
      const upRes = runFrames(engine, swipeUp);
      expect(upRes.commands).toContainEqual({ type: "mission_control", kind: "all" });

      // Swipe down during 1200ms cooldown -> ignored
      const swipeDownEarly = generateVerticalSwipeSequence({
        direction: "down",
        pose: "OPEN_PALM",
        startMs: 500,
        stepMs: 34,
        frameCount: 8,
        velocityScreensPerSec: 2.0,
      });
      const earlyRes = runFrames(engine, swipeDownEarly);
      expect(earlyRes.commands.filter((c) => c.type === "mission_control")).toHaveLength(0);

      // Swipe down after 1200ms cooldown -> emits kind: "app"
      const swipeDownAfter = generateVerticalSwipeSequence({
        direction: "down",
        pose: "OPEN_PALM",
        startMs: 1600,
        stepMs: 34,
        frameCount: 8,
        velocityScreensPerSec: 2.0,
      });
      const afterRes = runFrames(engine, swipeDownAfter);
      expect(afterRes.commands).toContainEqual({ type: "mission_control", kind: "app" });
    });
  });

  describe("typing-zone guard, priority order, and anti-false-trigger", () => {
    it("blocks all gestures when wrist.y > 0.85 (typing zone)", () => {
      const poses: Array<"THREE_FINGERS" | "FIST" | "PINCH" | "THUMB_UP" | "TWO_FINGERS"> = [
        "THREE_FINGERS",
        "FIST",
        "PINCH",
        "THUMB_UP",
        "TWO_FINGERS",
      ];
      for (const pose of poses) {
        const engine = createWindowModeEngine();
        const frames = generatePoseSequence({
          pose,
          wristY: 0.88,
          x: 0.5,
          startMs: 0,
          durationMs: 800,
          stepMs: 34,
        });
        const { updates, commands } = runFrames(engine, frames);
        expect(commands).toHaveLength(0);
        expect(updates.every((u) => u.phase === "idle")).toBe(true);
      }
    });

    it("enforces priority order: grabbing > confirm_close > desktop > selecting > new_window > mission_control", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      // While in grabbing, FIST or PEACE must not preempt grabbing
      const pinch = generatePoseSequence({
        pose: "PINCH",
        pinchRatio: 0.15,
        x: 0.5,
        y: 0.45,
        startMs: 0,
        durationMs: 360,
        stepMs: 34,
      });
      runFrames(engine, pinch);

      const fistWhileGrabbing = generatePoseSequence({
        pose: "FIST",
        x: 0.5,
        y: 0.45,
        startMs: 200,
        durationMs: 750,
        stepMs: 34,
      });
      const res = runFrames(engine, fistWhileGrabbing);
      expect(res.commands.filter((c) => c.type === "close")).toHaveLength(0);
    });

    it("does not trigger any commands when talking or waving", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      // Oscillate NEUTRAL / OPEN_PALM horizontally (waving)
      const frames: WindowFrame[] = [];
      for (let i = 0; i < 40; i++) {
        const x = 0.3 + 0.4 * (0.5 + 0.5 * Math.sin(i * 0.7));
        const pose = i % 2 === 0 ? "NEUTRAL" : "OPEN_PALM";
        frames.push({
          landmarks: createWindowLandmarks({ pose, x, y: 0.45 }),
          nowMs: i * 34,
        });
      }
      const { commands } = runFrames(engine, frames);
      expect(commands).toHaveLength(0);
    });

    it("resets internal state cleanly on reset()", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 120,
          stepMs: 34,
        }),
      );
      engine.reset();
      const res = engine.process(createWindowLandmarks({ pose: "NEUTRAL", x: 0.5, y: 0.45 }), 300);
      expect(res.update?.phase).toBe("idle");
      expect(res.commands).toHaveLength(0);
    });
  });

  describe("Window Mode v6 pose stability, tolerance, and disambiguation", () => {
    it("ignores single-frame wrong pose flicker and requires >= 3 stable frames & >= 80ms to release", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      // Enter selecting with TWO_FINGERS (>= 250ms)
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.5,
          y: 0.45,
          startMs: 0,
          durationMs: 280,
          stepMs: 34,
        }),
      );

      // Inject 1 frame of FIST (flicker) then resume TWO_FINGERS -> stays selecting
      const flicker = engine.process(
        createWindowLandmarks({ pose: "FIST", x: 0.5, y: 0.45 }),
        314,
      );
      expect(flicker.update?.phase).toBe("selecting");

      const resume = engine.process(
        createWindowLandmarks({ pose: "TWO_FINGERS", x: 0.5, y: 0.45 }),
        348,
      );
      expect(resume.update?.phase).toBe("selecting");

      // Inject 2 frames of OPEN_PALM (< 3 frames / < 80ms) -> still stays in selecting
      const twoOpen = generatePoseSequence({
        pose: "OPEN_PALM",
        x: 0.5,
        y: 0.45,
        startMs: 382,
        durationMs: 34, // 2 frames: 382, 416
        stepMs: 34,
      });
      const twoRes = runFrames(engine, twoOpen);
      expect(twoRes.updates.every((u) => u.phase === "selecting")).toBe(true);
    });

    it("accepts finger extension ratio > 1.08 and keeps previous pose on 'unknown' ratios [1.0, 1.08]", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      // TWO_FINGERS with index & middle at 1.10 (> 1.08) held >= 250ms -> enters selecting
      const softTwo = generatePoseSequence({
        pose: "TWO_FINGERS",
        fingerRatios: { index: 1.1, middle: 1.1 },
        x: 0.5,
        y: 0.45,
        startMs: 0,
        durationMs: 280,
        stepMs: 34,
      });
      const softRes = runFrames(engine, softTwo);
      expect(softRes.updates[softRes.updates.length - 1].phase).toBe("selecting");

      // Ring moves into unknown band (1.04) -> keeps TWO_FINGERS (stays selecting, does NOT flip to THREE_FINGERS/launcher)
      const unknownRing = generatePoseSequence({
        pose: "TWO_FINGERS",
        fingerRatios: { index: 1.1, middle: 1.1, ring: 1.04 },
        x: 0.5,
        y: 0.45,
        startMs: 314,
        durationMs: 200,
        stepMs: 34,
      });
      const unknownRes = runFrames(engine, unknownRing);
      expect(unknownRes.updates.every((u) => u.phase === "selecting")).toBe(true);
    });

    it("unambiguously disambiguates TWO_FINGERS vs THREE_FINGERS by ring finger ratio", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      engine.setTileCount(4);

      // TWO_FINGERS (ring curled, ratio 0.85) held >= 250ms -> stays selecting, never opens desktop or launcher
      const two = generatePoseSequence({
        pose: "TWO_FINGERS",
        fingerRatios: { ring: 0.85 },
        x: 0.5,
        y: 0.45,
        startMs: 0,
        durationMs: 300,
        stepMs: 34,
      });
      const pRes = runFrames(engine, two);
      expect(pRes.updates.some((u) => u.phase === "desktop")).toBe(false);
      expect(pRes.updates.some((u) => u.phase === "launcher")).toBe(false);
      expect(pRes.updates.some((u) => u.phase === "selecting")).toBe(true);

      // Reset and test THREE_FINGERS (ring extended, ratio 1.15) held >= 250ms -> opens desktop, never emits refresh_windows/focus
      engine.reset();
      const three = generatePoseSequence({
        pose: "THREE_FINGERS",
        fingerRatios: { ring: 1.15 },
        x: 0.5,
        y: 0.3,
        startMs: 400,
        durationMs: 300,
        stepMs: 34,
      });
      const tRes = runFrames(engine, three);
      expect(tRes.updates[tRes.updates.length - 1].phase).toBe("desktop");
      expect(tRes.commands.some((c) => c.type === "refresh_windows")).toBe(false);
      expect(tRes.commands.some((c) => c.type === "focus")).toBe(false);
    });
  });

  describe("Window Mode v8 easier swipes + sensitivity setting", () => {
    function openSelecting(
      engine: ReturnType<typeof createWindowModeEngine>,
      x = 0.4,
      y = 0.45,
      startMs = 0,
    ) {
      return runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x,
          y,
          startMs,
          durationMs: 280,
          stepMs: 34,
        }),
      );
    }

    function openDesktop(
      engine: ReturnType<typeof createWindowModeEngine>,
      x = 0.4,
      y = 0.45,
      startMs = 0,
    ) {
      return runFrames(
        engine,
        generatePoseSequence({
          pose: "THREE_FINGERS",
          x,
          y,
          startMs,
          durationMs: 280,
          stepMs: 34,
        }),
      );
    }

    it("steps once at default sensitivity (0.7) on a moderate swipe (peak ~0.7/s, displacement ~0.10, ~600ms)", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at 1
      openSelecting(engine, 0.4, 0.45, 0);

      // Moderate bell-shaped swipe: dx = 0.115 over 600ms, sharpness = 8 -> peak ~0.70/s
      const swipe = runFrames(
        engine,
        generateBellSwipeSequence({
          pose: "TWO_FINGERS",
          startX: 0.4,
          startY: 0.45,
          dx: 0.115,
          startMs: 314,
          durationMs: 600,
          stepMs: 34,
          sharpness: 8,
        }),
      );
      const settle = runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.515,
          y: 0.45,
          startMs: 948,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      const all = [...swipe.updates, ...settle.updates];
      expect(all.at(-1)!.selectedIndex).toBe(2);
    });

    it("never steps on slow drift (0.2/s) even at high sensitivity (1.0)", () => {
      for (const s of [0.7, 1.0]) {
        const engine = createWindowModeEngine();
        engine.setSwipeSensitivity(s);
        engine.setWindowCount(4);
        openSelecting(engine, 0.25, 0.45, 0);

        const drift = runFrames(
          engine,
          generateMoveSequence({
            pose: "TWO_FINGERS",
            startX: 0.25,
            startY: 0.45,
            endX: 0.55,
            endY: 0.45,
            startMs: 314,
            durationMs: 1500, // 0.20/s
            stepMs: 34,
          }),
        );
        expect(drift.updates.every((u) => u.selectedIndex === 1)).toBe(true);
      }
    });

    it("rejects the moderate swipe at low sensitivity (0.2) and accepts an even gentler swipe at high sensitivity (1.0)", () => {
      // Low sensitivity (0.2): startSpeed = 0.96, minDisplacement = 0.14 -> rejects moderate swipe
      const lowEngine = createWindowModeEngine();
      lowEngine.setSwipeSensitivity(0.2);
      lowEngine.setWindowCount(4);
      openSelecting(lowEngine, 0.4, 0.45, 0);

      const modAtLow = runFrames(
        lowEngine,
        generateBellSwipeSequence({
          pose: "TWO_FINGERS",
          startX: 0.4,
          startY: 0.45,
          dx: 0.115,
          startMs: 314,
          durationMs: 600,
          stepMs: 34,
          sharpness: 8,
        }),
      );
      expect(modAtLow.updates.every((u) => u.selectedIndex === 1)).toBe(true);

      // Gentle swipe: dx = 0.08 over 340ms (sharpness 2 -> peak ~0.47/s)
      // Rejected at default (0.7: startSpeed 0.61, minDisplacement 0.09)
      const defEngine = createWindowModeEngine();
      defEngine.setWindowCount(4);
      openSelecting(defEngine, 0.4, 0.45, 0);
      const gentleAtDefault = runFrames(
        defEngine,
        generateBellSwipeSequence({
          pose: "TWO_FINGERS",
          startX: 0.4,
          startY: 0.45,
          dx: 0.08,
          startMs: 314,
          durationMs: 340,
          stepMs: 34,
          sharpness: 2,
        }),
      );
      expect(gentleAtDefault.updates.every((u) => u.selectedIndex === 1)).toBe(true);

      // Accepted at high sensitivity (1.0: startSpeed 0.40, continueSpeed 0.15, minDisplacement 0.06)
      const highEngine = createWindowModeEngine();
      highEngine.setSwipeSensitivity(1.0);
      highEngine.setWindowCount(4);
      openSelecting(highEngine, 0.4, 0.45, 0);
      const gentleAtHigh = runFrames(
        highEngine,
        generateBellSwipeSequence({
          pose: "TWO_FINGERS",
          startX: 0.4,
          startY: 0.45,
          dx: 0.08,
          startMs: 314,
          durationMs: 340,
          stepMs: 34,
          sharpness: 2,
        }),
      );
      expect(gentleAtHigh.updates.at(-1)!.selectedIndex).toBe(2);
    });

    it("yields exactly one step on an out-and-back swipe at every sensitivity", () => {
      for (const s of [0.0, 0.2, 0.5, 0.7, 1.0]) {
        const engine = createWindowModeEngine();
        engine.setSwipeSensitivity(s);
        engine.setWindowCount(4); // starts at 1
        openSelecting(engine, 0.4, 0.45, 0);

        const out = runFrames(
          engine,
          generateMoveSequence({
            pose: "TWO_FINGERS",
            startX: 0.4,
            startY: 0.45,
            endX: 0.62,
            endY: 0.45,
            startMs: 314,
            durationMs: 136,
            stepMs: 34,
          }),
        );
        expect(out.updates.at(-1)!.selectedIndex).toBe(2);

        // Brief pause + return stroke at same speed -> swallowed by return-stroke guard
        runFrames(
          engine,
          generatePoseSequence({
            pose: "TWO_FINGERS",
            x: 0.62,
            y: 0.45,
            startMs: 484,
            durationMs: 102,
            stepMs: 34,
          }),
        );
        const back = runFrames(
          engine,
          generateMoveSequence({
            pose: "TWO_FINGERS",
            startX: 0.62,
            startY: 0.45,
            endX: 0.4,
            endY: 0.45,
            startMs: 620,
            durationMs: 136,
            stepMs: 34,
          }),
        );
        const settle = runFrames(
          engine,
          generatePoseSequence({
            pose: "TWO_FINGERS",
            x: 0.4,
            y: 0.45,
            startMs: 790,
            durationMs: 136,
            stepMs: 34,
          }),
        );
        expect([...back.updates, ...settle.updates].every((u) => u.selectedIndex === 2)).toBe(true);
      }
    });

    it("allows a deliberately faster reverse swipe (peak > 1.25x the first) to step back during the guard window", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at 1, default s = 0.7 (re-arm ~345ms, guard 690ms)
      openSelecting(engine, 0.4, 0.45, 0);

      // First swipe right: +0.12 in 170ms (~0.71/s) -> steps to 2
      const first = runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.4,
          startY: 0.45,
          endX: 0.52,
          endY: 0.45,
          startMs: 314,
          durationMs: 170,
          stepMs: 34,
        }),
      );
      expect(first.updates.at(-1)!.selectedIndex).toBe(2);

      // Settle ~380ms to satisfy re-arm (>= 345ms & speed < 0.39 for >= 100ms), still inside 690ms guard
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.52,
          y: 0.45,
          startMs: 518,
          durationMs: 380,
          stepMs: 34,
        }),
      );

      // Deliberately FASTER reverse swipe left: -0.24 in 136ms (~1.76/s >> 1.25 * 0.71/s) -> steps back to 1
      const fastBack = runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.52,
          startY: 0.45,
          endX: 0.28,
          endY: 0.45,
          startMs: 932,
          durationMs: 136,
          stepMs: 34,
        }),
      );
      expect(fastBack.updates.at(-1)!.selectedIndex).toBe(1);
    });

    it("does not cancel a swipe on one noisy opposite-sign frame (<60ms) mid-swipe", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at 1
      openSelecting(engine, 0.35, 0.45, 0);

      // Build swipe right with a single 34ms backward jitter frame in the middle
      const frames: WindowFrame[] = [];
      const xs = [0.38, 0.41, 0.44, 0.43, 0.46, 0.49, 0.52];
      for (let i = 0; i < xs.length; i++) {
        frames.push({
          landmarks: createWindowLandmarks({ pose: "TWO_FINGERS", x: xs[i], y: 0.45 }),
          nowMs: 314 + i * 34,
        });
      }
      const res = runFrames(engine, frames);
      expect(res.updates.at(-1)!.selectedIndex).toBe(2);
    });

    it("accepts diagonal swipes (|dx| >= 0.8*|dy|) and rejects mostly-vertical swipes", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4); // starts at 1
      openSelecting(engine, 0.35, 0.45, 0);

      // Mostly vertical: dx = 0.08, dy = 0.20 (|dx| = 0.4*|dy| < 0.8*|dy|) -> ignored
      const mostlyVert = runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.35,
          startY: 0.45,
          endX: 0.43,
          endY: 0.25,
          startMs: 314,
          durationMs: 170,
          stepMs: 34,
        }),
      );
      expect(mostlyVert.updates.every((u) => u.selectedIndex === 1)).toBe(true);

      // Settle
      runFrames(
        engine,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.43,
          y: 0.25,
          startMs: 518,
          durationMs: 400,
          stepMs: 34,
        }),
      );

      // Diagonal: dx = 0.14, dy = 0.14 (|dx| = 1.0*|dy| >= 0.8*|dy|) -> counts and steps to 2
      const diag = runFrames(
        engine,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.43,
          startY: 0.25,
          endX: 0.57,
          endY: 0.39,
          startMs: 952,
          durationMs: 170,
          stepMs: 34,
        }),
      );
      expect(diag.updates.at(-1)!.selectedIndex).toBe(2);
    });

    it("tolerates 4-5 wrong-pose frames during an active swipe (needs 6) and <650ms hand loss mid-swipe", () => {
      // Part A: 5 frames of wrong pose mid-swipe does NOT close selecting; 6 frames DOES
      const engineA = createWindowModeEngine();
      engineA.setWindowCount(4);
      openSelecting(engineA, 0.35, 0.45, 0);

      // Start swipe right so swipe candidate is active (|vx| >= continueSpeed)
      runFrames(
        engineA,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.35,
          startY: 0.45,
          endX: 0.41,
          endY: 0.45,
          startMs: 314,
          durationMs: 68,
          stepMs: 34,
        }),
      );

      // Inject 5 frames of OPEN_PALM (blur-induced misclassification) while moving -> stays selecting
      const fiveWrong = runFrames(
        engineA,
        generateMoveSequence({
          pose: "OPEN_PALM",
          startX: 0.43,
          startY: 0.45,
          endX: 0.51,
          endY: 0.45,
          startMs: 416,
          durationMs: 136, // 5 frames: 416, 450, 484, 518, 552
          stepMs: 34,
        }),
      );
      expect(fiveWrong.updates.every((u) => u.phase === "selecting")).toBe(true);
      expect(fiveWrong.commands.filter((c) => c.type === "focus")).toHaveLength(0);

      // Resume TWO_FINGERS -> still selecting
      const resumed = runFrames(
        engineA,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.51,
          y: 0.45,
          startMs: 586,
          durationMs: 102,
          stepMs: 34,
        }),
      );
      expect(resumed.updates.at(-1)!.phase).toBe("selecting");

      // Start another swipe, then inject 6 frames of OPEN_PALM -> closes & commits focus
      runFrames(
        engineA,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.51,
          startY: 0.45,
          endX: 0.57,
          endY: 0.45,
          startMs: 722,
          durationMs: 68,
          stepMs: 34,
        }),
      );
      const sixWrong = runFrames(
        engineA,
        generatePoseSequence({
          pose: "OPEN_PALM",
          x: 0.57,
          y: 0.45,
          startMs: 824,
          durationMs: 170, // 6 frames: 824..994
          stepMs: 34,
        }),
      );
      expect(sixWrong.updates.at(-1)!.phase).toBe("idle");
      expect(sixWrong.commands.some((c) => c.type === "focus")).toBe(true);

      // Part B: hand loss 544ms (< 650ms) mid-swipe does NOT commit
      const engineB = createWindowModeEngine();
      engineB.setWindowCount(4);
      openSelecting(engineB, 0.35, 0.45, 0);
      runFrames(
        engineB,
        generateMoveSequence({
          pose: "TWO_FINGERS",
          startX: 0.35,
          startY: 0.45,
          endX: 0.42,
          endY: 0.45,
          startMs: 314,
          durationMs: 68,
          stepMs: 34,
        }),
      );
      const gap = runFrames(
        engineB,
        generateHandLossGap({ startMs: 416, durationMs: 544, stepMs: 34 }), // 544ms (< 650ms, >= 400ms)
      );
      expect(gap.commands.filter((c) => c.type === "focus")).toHaveLength(0);
      const reacquire = runFrames(
        engineB,
        generatePoseSequence({
          pose: "TWO_FINGERS",
          x: 0.42,
          y: 0.45,
          startMs: 994,
          durationMs: 102,
          stepMs: 34,
        }),
      );
      expect(reacquire.updates.at(-1)!.phase).toBe("selecting");
      expect(reacquire.commands.filter((c) => c.type === "focus")).toHaveLength(0);
    });

    it("applies the same swipe sensitivity to three-finger desktop switching", () => {
      // Low sensitivity (0.2): rejects moderate swipe
      const lowEngine = createWindowModeEngine();
      lowEngine.setSwipeSensitivity(0.2);
      openDesktop(lowEngine, 0.4, 0.45, 0);
      const lowRes = runFrames(
        lowEngine,
        generateBellSwipeSequence({
          pose: "THREE_FINGERS",
          startX: 0.4,
          startY: 0.45,
          dx: 0.115,
          startMs: 314,
          durationMs: 600,
          stepMs: 34,
          sharpness: 8,
        }),
      );
      expect(lowRes.commands.filter((c) => c.type === "switch_desktop")).toHaveLength(0);

      // Default sensitivity (0.7): accepts moderate swipe
      const defEngine = createWindowModeEngine();
      openDesktop(defEngine, 0.4, 0.45, 0);
      const defRes = runFrames(
        defEngine,
        generateBellSwipeSequence({
          pose: "THREE_FINGERS",
          startX: 0.4,
          startY: 0.45,
          dx: 0.115,
          startMs: 314,
          durationMs: 600,
          stepMs: 34,
          sharpness: 8,
        }),
      );
      expect(defRes.commands).toEqual([{ type: "switch_desktop", direction: "right" }]);

      // High sensitivity (1.0): accepts gentle swipe
      const highEngine = createWindowModeEngine();
      highEngine.setSwipeSensitivity(1.0);
      openDesktop(highEngine, 0.4, 0.45, 0);
      const highRes = runFrames(
        highEngine,
        generateBellSwipeSequence({
          pose: "THREE_FINGERS",
          startX: 0.4,
          startY: 0.45,
          dx: 0.08,
          startMs: 314,
          durationMs: 340,
          stepMs: 34,
          sharpness: 2,
        }),
      );
      expect(highRes.commands).toEqual([{ type: "switch_desktop", direction: "right" }]);
    });
  });
});
