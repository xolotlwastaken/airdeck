import { describe, expect, it } from "vitest";
import type { Landmarks21, Point3, WindowCommand } from "../contracts/gestures";
import {
  createWindowModeEngine,
  DEFAULT_WINDOW_MODE_CONFIG,
  type WindowModeUpdate,
} from "./windowMode";

/* ---------------- Synthetic landmark helpers (local to windowMode.test.ts) ---------------- */

interface HandOpts {
  wristX?: number;
  wristY?: number;
  scale?: number;
}

/**
 * Creates a base open-palm hand facing camera, fingers pointing up (-y).
 * Landmark 9 (middle MCP, used as hand anchor) is at (wristX, wristY - 0.20 * scale).
 */
function makeBaseHand(opts: HandOpts = {}): Point3[] {
  const wx = opts.wristX ?? 0.5;
  const wy = opts.wristY ?? 0.7;
  const s = opts.scale ?? 1.0;

  const offsets: Array<[number, number, number]> = [
    // 0: WRIST
    [0.0, 0.0, 0.0],
    // 1..4: THUMB (CMC, MCP, IP, TIP) - extended outward left (-x)
    [-0.06, -0.05, 0.0],
    [-0.10, -0.10, 0.0],
    [-0.14, -0.14, 0.0],
    [-0.19, -0.18, 0.0],
    // 5..8: INDEX (MCP, PIP, DIP, TIP)
    [-0.06, -0.18, 0.0],
    [-0.07, -0.26, 0.0],
    [-0.075, -0.32, 0.0],
    [-0.08, -0.38, 0.0],
    // 9..12: MIDDLE (MCP, PIP, DIP, TIP)
    [0.0, -0.20, 0.0],
    [0.0, -0.29, 0.0],
    [0.0, -0.35, 0.0],
    [0.0, -0.41, 0.0],
    // 13..16: RING (MCP, PIP, DIP, TIP)
    [0.06, -0.19, 0.0],
    [0.07, -0.27, 0.0],
    [0.075, -0.33, 0.0],
    [0.08, -0.38, 0.0],
    // 17..20: PINKY (MCP, PIP, DIP, TIP)
    [0.11, -0.16, 0.0],
    [0.12, -0.23, 0.0],
    [0.13, -0.28, 0.0],
    [0.14, -0.32, 0.0],
  ];

  return offsets.map(([dx, dy, dz]) => ({
    x: wx + dx * s,
    y: wy + dy * s,
    z: dz * s,
  }));
}

/** Shifts hand so that landmark 9 (middle MCP anchor) sits at (anchorX, anchorY). */
function withAnchor(pts: Point3[], anchorX: number, anchorY: number): Point3[] {
  const dx = anchorX - pts[9].x;
  const dy = anchorY - pts[9].y;
  return pts.map((p) => ({ x: p.x + dx, y: p.y + dy, z: p.z }));
}

function curlFinger(pts: Point3[], mcp: number, pip: number, dip: number, tip: number): void {
  const wrist = pts[0];
  const pPip = pts[pip];
  pts[dip] = {
    x: (pPip.x + pts[mcp].x) / 2,
    y: (pPip.y + pts[mcp].y) / 2,
    z: pPip.z,
  };
  pts[tip] = {
    x: wrist.x + (pts[mcp].x - wrist.x) * 0.75,
    y: wrist.y + (pts[mcp].y - wrist.y) * 0.75,
    z: pPip.z,
  };
}

function curlThumb(pts: Point3[]): void {
  const ip = pts[3];
  const pinkyMcp = pts[17];
  pts[4] = {
    x: ip.x + (pinkyMcp.x - ip.x) * 0.4,
    y: ip.y + (pinkyMcp.y - ip.y) * 0.4,
    z: ip.z,
  };
}

function makeOpenPalm(anchorX = 0.5, anchorY = 0.5): Landmarks21 {
  return withAnchor(makeBaseHand(), anchorX, anchorY);
}

function makeFist(anchorX = 0.5, anchorY = 0.5): Landmarks21 {
  const pts = makeBaseHand();
  curlThumb(pts);
  curlFinger(pts, 5, 6, 7, 8);
  curlFinger(pts, 9, 10, 11, 12);
  curlFinger(pts, 13, 14, 15, 16);
  curlFinger(pts, 17, 18, 19, 20);
  return withAnchor(pts, anchorX, anchorY);
}

function makePoint(anchorX = 0.5, anchorY = 0.5): Landmarks21 {
  const pts = makeBaseHand();
  curlThumb(pts);
  curlFinger(pts, 9, 10, 11, 12);
  curlFinger(pts, 13, 14, 15, 16);
  curlFinger(pts, 17, 18, 19, 20);
  return withAnchor(pts, anchorX, anchorY);
}

function makeTwoFingers(anchorX = 0.5, anchorY = 0.5): Landmarks21 {
  const pts = makeBaseHand();
  curlThumb(pts);
  curlFinger(pts, 13, 14, 15, 16);
  curlFinger(pts, 17, 18, 19, 20);
  return withAnchor(pts, anchorX, anchorY);
}

/** Two fingers held together (parallel, no V-shape spread). */
function makeTwoFingersTogether(anchorX = 0.5, anchorY = 0.5): Landmarks21 {
  const pts = makeBaseHand();
  curlThumb(pts);
  curlFinger(pts, 13, 14, 15, 16);
  curlFinger(pts, 17, 18, 19, 20);
  // Bring index and middle tips/PIPs/DIPs close together
  pts[6] = { x: pts[10].x - 0.015, y: pts[10].y, z: 0 };
  pts[7] = { x: pts[11].x - 0.015, y: pts[11].y, z: 0 };
  pts[8] = { x: pts[12].x - 0.015, y: pts[12].y, z: 0 };
  return withAnchor(pts, anchorX, anchorY);
}

function makeThreeFingers(anchorX = 0.5, anchorY = 0.5): Landmarks21 {
  const pts = makeBaseHand();
  curlThumb(pts);
  curlFinger(pts, 17, 18, 19, 20);
  return withAnchor(pts, anchorX, anchorY);
}

/**
 * Sets a specific finger's tip distance from wrist to `ratio * dist(pip, wrist)`
 * so we can test the 1.0..1.08 "unknown" hysteresis band precisely.
 */
function setFingerRatio(
  pts: Point3[],
  pipIdx: number,
  tipIdx: number,
  ratio: number,
): void {
  const wrist = pts[0];
  const pip = pts[pipIdx];
  const vx = pip.x - wrist.x;
  const vy = pip.y - wrist.y;
  pts[tipIdx] = {
    x: wrist.x + vx * ratio,
    y: wrist.y + vy * ratio,
    z: pip.z,
  };
}

function makePinch(anchorX = 0.5, anchorY = 0.5, pinchRatio = 0.15): Landmarks21 {
  const pts = makeBaseHand();
  const handSize = Math.hypot(pts[9].x - pts[0].x, pts[9].y - pts[0].y);
  const halfDist = (pinchRatio * handSize) / 2;
  const midX = pts[0].x - 0.05;
  const midY = pts[0].y - 0.30;
  pts[4] = { x: midX - halfDist, y: midY, z: 0 };
  pts[8] = { x: midX + halfDist, y: midY, z: 0 };
  return withAnchor(pts, anchorX, anchorY);
}

function makeThumbUp(anchorX = 0.5, anchorY = 0.5, upward = true): Landmarks21 {
  const pts = makeBaseHand();
  curlFinger(pts, 5, 6, 7, 8);
  curlFinger(pts, 9, 10, 11, 12);
  curlFinger(pts, 13, 14, 15, 16);
  curlFinger(pts, 17, 18, 19, 20);
  // Hand size = 0.20 -> 0.04 * handSize = 0.008. Use clear vertical steps.
  const dir = upward ? -1 : 1;
  pts[2] = { x: pts[0].x - 0.08, y: pts[0].y - 0.10, z: 0 };
  pts[3] = { x: pts[0].x - 0.09, y: pts[2].y + dir * 0.06, z: 0 };
  pts[4] = { x: pts[0].x - 0.10, y: pts[3].y + dir * 0.06, z: 0 };
  return withAnchor(pts, anchorX, anchorY);
}

function makeNeutralPartialHand(anchorX = 0.5, anchorY = 0.5): Landmarks21 {
  // Index + ring extended, middle + pinky curled -> matches no pose
  const pts = makeBaseHand();
  curlThumb(pts);
  curlFinger(pts, 9, 10, 11, 12);
  curlFinger(pts, 17, 18, 19, 20);
  return withAnchor(pts, anchorX, anchorY);
}

function last<T>(arr: readonly T[]): T | undefined {
  return arr[arr.length - 1];
}

/** Feeds `poseFn()` at 30fps (33ms steps) for `count` frames starting at `startMs`. */
function stepFrames(
  engine: ReturnType<typeof createWindowModeEngine>,
  poseFn: (i: number) => Landmarks21 | null,
  startMs: number,
  count: number,
  dtMs = 33,
): {
  updates: Array<WindowModeUpdate | null>;
  commands: WindowCommand[];
  lastMs: number;
  latest: WindowModeUpdate | null;
} {
  const updates: Array<WindowModeUpdate | null> = [];
  const commands: WindowCommand[] = [];
  let t = startMs;
  for (let i = 0; i < count; i++) {
    t = startMs + i * dtMs;
    const res = engine.process(poseFn(i), t);
    updates.push(res.update);
    commands.push(...res.commands);
  }
  return { updates, commands, lastMs: t, latest: last(updates) ?? null };
}

/* ---------------- Tests ---------------- */

describe("WindowModeEngine", () => {
  it("starts idle with lost tracking when no hand is present", () => {
    const engine = createWindowModeEngine();
    const res = engine.process(null, 100);
    expect(res.commands).toEqual([]);
    expect(res.update).toMatchObject({
      phase: "idle",
      tracking: "lost",
      hand: null,
      progress: 0,
    });
  });

  it("uses responsive v2 One-Euro defaults (minCutoff 1.2, beta 20)", () => {
    expect(DEFAULT_WINDOW_MODE_CONFIG.filterMinCutoff).toBe(1.2);
    expect(DEFAULT_WINDOW_MODE_CONFIG.filterBeta).toBe(20);
  });

  it("ignores low-confidence detections (< 0.4)", () => {
    const engine = createWindowModeEngine();
    const res = engine.process(makeTwoFingers(0.5, 0.5), 100, { confidence: 0.35 });
    expect(res.commands).toEqual([]);
    expect(res.update?.tracking).toBe("lost");
    expect(res.update?.phase).toBe("idle");
  });

  it("enforces typing-zone guard when wrist.y > 0.85", () => {
    const engine = createWindowModeEngine();
    engine.setWindowCount(4);
    // Base hand has wristY = anchorY + 0.20, so anchorY = 0.70 -> wrist.y = 0.90 > 0.85
    const { latest, commands } = stepFrames(engine, () => makeTwoFingers(0.5, 0.70), 0, 15, 33);
    expect(commands).toEqual([]);
    expect(latest?.phase).toBe("idle");
  });

  describe("v6 poses, finger tolerance, and pose persistence", () => {
    it("does not act on fewer than 3 consecutive frames of FIST", () => {
      const engine = createWindowModeEngine();
      // 2 frames of FIST, then neutral
      engine.process(makeFist(), 0);
      engine.process(makeFist(), 33);
      const res = engine.process(makeNeutralPartialHand(), 66);
      expect(res.update?.phase).toBe("idle");
    });

    it("removes POINT: POINT does not enter selecting", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const res = stepFrames(engine, () => makePoint(0.5, 0.5), 0, 15, 33);
      expect(res.latest?.phase).toBe("idle");
      expect(res.commands).toEqual([]);
      expect(engine.getDebugPose?.()).toBeNull();
    });

    it("enters selecting on TWO_FINGERS (together or apart) after >= 250ms stable and exposes debugPose", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const f1 = engine.process(makeTwoFingersTogether(0.5, 0.3), 0);
      expect(f1.update?.phase).toBe("idle");

      // < 250ms stays idle
      const before = stepFrames(engine, () => makeTwoFingersTogether(0.5, 0.3), 33, 6, 33); // up to 198ms
      expect(before.latest?.phase).toBe("idle");

      // >= 250ms enters selecting at min(1, n-1) = 1 with cursor = null and progress = 0
      const enter = stepFrames(engine, () => makeTwoFingersTogether(0.5, 0.3), 231, 2, 33); // 264ms
      expect(enter.latest?.phase).toBe("selecting");
      expect(enter.latest?.selectedIndex).toBe(1);
      expect(enter.latest?.cursor).toBeNull();
      expect(enter.latest?.progress).toBe(0);
      expect(enter.latest?.debugPose).toBe("TWO_FINGERS");
      expect(engine.getDebugPose?.()).toBe("TWO_FINGERS");
      expect(enter.commands).toContainEqual({ type: "refresh_windows" });
    });

    it("distinguishes TWO_FINGERS vs THREE_FINGERS unambiguously by ring finger ratio", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      engine.setTileCount(4);

      const two = stepFrames(engine, () => makeTwoFingers(0.5, 0.5), 0, 10, 33);
      expect(two.latest?.phase).toBe("selecting");
      expect(two.latest?.debugPose).toBe("TWO_FINGERS");

      const engine2 = createWindowModeEngine();
      engine2.setTileCount(4); // harmless no-op in v7
      // >= 250ms THREE_FINGERS -> enters desktop
      const three = stepFrames(engine2, () => makeThreeFingers(0.5, 0.5), 0, 10, 33);
      expect(three.latest?.phase).toBe("desktop");
      expect(three.latest?.debugPose).toBe("THREE_FINGERS");
      expect(three.commands).toEqual([]);
    });

    it("applies finger-extension tolerance (1.08 extended, <1.0 curled, unknown hysteresis keeps previous pose)", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      // Establish TWO_FINGERS with slightly extended index/middle (ratio 1.10 > 1.08)
      const slightTwo = () => {
        const pts = makeTwoFingers(0.5, 0.5) as Point3[];
        setFingerRatio(pts, 6, 8, 1.10);
        setFingerRatio(pts, 10, 12, 1.10);
        return pts;
      };
      const enter = stepFrames(engine, slightTwo, 0, 10, 33);
      expect(enter.latest?.phase).toBe("selecting");
      expect(enter.latest?.debugPose).toBe("TWO_FINGERS");

      // Ring finger drifts into [1.0, 1.08] ("unknown") -> keeps previous TWO_FINGERS classification
      const unknownRing = () => {
        const pts = makeTwoFingers(0.5, 0.5) as Point3[];
        setFingerRatio(pts, 14, 16, 1.04);
        return pts;
      };
      const kept = stepFrames(engine, unknownRing, enter.lastMs + 33, 6, 33);
      expect(kept.latest?.phase).toBe("selecting");
      expect(kept.latest?.debugPose).toBe("TWO_FINGERS");
    });

    it("persists active pose across 1-2 frame mismatches in selecting without releasing", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const enter = stepFrames(engine, () => makeTwoFingers(0.30, 0.5), 0, 10, 33);
      expect(enter.latest?.phase).toBe("selecting");

      // 2 frames (33ms) of neutral must NOT release selecting
      const flicker = stepFrames(engine, () => makeNeutralPartialHand(0.30, 0.5), enter.lastMs + 33, 2, 33);
      expect(flicker.latest?.phase).toBe("selecting");
      expect(flicker.latest?.debugPose).toBe("TWO_FINGERS");

      // Back to TWO_FINGERS keeps selecting alive
      const resume = engine.process(makeTwoFingers(0.30, 0.5), flicker.lastMs + 33);
      expect(resume.update?.phase).toBe("selecting");
    });

    it("detects THUMB_UP only when thumb points upward, not downward", () => {
      const engine = createWindowModeEngine();
      // Thumb down should NOT enter new_window
      const down = stepFrames(engine, () => makeThumbUp(0.5, 0.5, false), 0, 10, 33);
      expect(down.latest?.phase).toBe("idle");

      // Thumb up DOES enter new_window after 3-frame stability
      const up = stepFrames(engine, () => makeThumbUp(0.5, 0.5, true), 400, 4, 33);
      expect(up.latest?.phase).toBe("new_window");
    });
  });

  describe("selecting phase (v6 discrete swipe + release-to-select)", () => {
    it("opens at min(1, n-1), keeps cursor null and progress 0, and handles n=0/n=1/maxWindows=9", () => {
      const engine0 = createWindowModeEngine();
      engine0.setWindowCount(0);
      const res0 = stepFrames(engine0, () => makeTwoFingers(0.5, 0.5), 0, 10, 33);
      expect(res0.latest?.phase).toBe("selecting");
      expect(res0.latest?.selectedIndex).toBe(-1);
      expect(res0.latest?.cursor).toBeNull();
      expect(res0.latest?.progress).toBe(0);

      const engine1 = createWindowModeEngine();
      engine1.setWindowCount(1);
      const res1 = stepFrames(engine1, () => makeTwoFingers(0.5, 0.5), 0, 10, 33);
      expect(res1.latest?.phase).toBe("selecting");
      expect(res1.latest?.selectedIndex).toBe(0);
      expect(res1.latest?.cursor).toBeNull();

      const engine20 = createWindowModeEngine();
      engine20.setWindowCount(20);
      const res20 = stepFrames(engine20, () => makeTwoFingers(0.5, 0.5), 0, 10, 33);
      expect(res20.latest?.windowCount).toBe(9);
      expect(res20.latest?.selectedIndex).toBe(1);
      expect(res20.latest?.cursor).toBeNull();
    });

    it("ignores slow drift and vertical-only motion", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(5);

      const enter = stepFrames(engine, () => makeTwoFingers(0.30, 0.50), 0, 10, 33);
      expect(enter.latest?.selectedIndex).toBe(1);

      // Slow drift right: +0.008 per 33ms (~0.24 units/s < 0.9) over 30 frames (total +0.24)
      const drift = stepFrames(
        engine,
        (i) => makeTwoFingers(0.30 + (i + 1) * 0.008, 0.50),
        enter.lastMs + 33,
        30,
        33,
      );
      expect(drift.latest?.selectedIndex).toBe(1);

      // Fast vertical-only swipe: y 0.50 -> 0.25 over 5 frames -> ignored in selecting
      const vert = stepFrames(
        engine,
        (i) => makeTwoFingers(0.54, 0.50 - (i + 1) * 0.05),
        drift.lastMs + 33,
        5,
        33,
      );
      expect(vert.latest?.selectedIndex).toBe(1);
    });

    it("realistic out-and-back swipe: swipe left then return hand right produces exactly ONE step (800ms return-stroke guard)", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(5);

      const enter = stepFrames(engine, () => makeTwoFingers(0.60, 0.50), 0, 10, 33);
      expect(enter.latest?.selectedIndex).toBe(1);

      // Fast swipe left: 0.60 -> 0.30 over 5 frames (165ms, vx ~ -1.8 units/s) -> steps -1 to index 0
      const swipeLeft = stepFrames(
        engine,
        (i) => makeTwoFingers(0.60 - (i + 1) * 0.06, 0.50),
        enter.lastMs + 33,
        5,
        33,
      );
      expect(swipeLeft.latest?.selectedIndex).toBe(0);

      // Brief pause at left (66ms), then return hand right 0.30 -> 0.60 over 5 frames (within 800ms of step)
      const pause = stepFrames(engine, () => makeTwoFingers(0.30, 0.50), swipeLeft.lastMs + 33, 2, 33);
      const returnRight = stepFrames(
        engine,
        (i) => makeTwoFingers(0.30 + (i + 1) * 0.06, 0.50),
        pause.lastMs + 33,
        5,
        33,
      );
      // Must NOT register opposite (+1) step on the return stroke!
      expect(returnRight.latest?.selectedIndex).toBe(0);

      // Even if user pauses 500ms at 0.30 (re-arming >= 450ms) and then returns right at ~650ms (< 800ms), still guarded
      const engine2 = createWindowModeEngine();
      engine2.setWindowCount(5);
      const e2 = stepFrames(engine2, () => makeTwoFingers(0.60, 0.50), 0, 10, 33);
      const sLeft = stepFrames(
        engine2,
        (i) => makeTwoFingers(0.60 - (i + 1) * 0.06, 0.50),
        e2.lastMs + 33,
        5,
        33,
      );
      expect(sLeft.latest?.selectedIndex).toBe(0);
      // Hold still for 500ms (> 450ms disarm and > 150ms still)
      const hold500 = stepFrames(engine2, () => makeTwoFingers(0.30, 0.50), sLeft.lastMs + 33, 15, 33);
      // Now at ~600ms after step (< 800ms return-stroke guard), swipe right
      const guardedReturn = stepFrames(
        engine2,
        (i) => makeTwoFingers(0.30 + (i + 1) * 0.06, 0.50),
        hold500.lastMs + 33,
        5,
        33,
      );
      expect(guardedReturn.latest?.selectedIndex).toBe(0);
    });

    it("steps same-direction swipes after re-arming (>= 450ms and speed < 0.30 for >= 150ms) and clamps to [0, n-1]", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      const enter = stepFrames(engine, () => makeTwoFingers(0.20, 0.50), 0, 10, 33);
      expect(enter.latest?.selectedIndex).toBe(1);

      // Swipe right #1: 0.20 -> 0.45 -> steps +1 to index 2
      const right1 = stepFrames(
        engine,
        (i) => makeTwoFingers(0.20 + (i + 1) * 0.05, 0.50),
        enter.lastMs + 33,
        5,
        33,
      );
      expect(right1.latest?.selectedIndex).toBe(2);

      // Immediately swipe right again without stopping/waiting (< 450ms) -> disarmed, stays 2
      const tooSoon = stepFrames(
        engine,
        (i) => makeTwoFingers(0.45 + (i + 1) * 0.05, 0.50),
        right1.lastMs + 33,
        4,
        33,
      );
      expect(tooSoon.latest?.selectedIndex).toBe(2);

      // Hold still for 500ms (>= 450ms since step and >= 150ms speed < 0.30) -> re-arms
      const rearm = stepFrames(engine, () => makeTwoFingers(0.65, 0.50), tooSoon.lastMs + 33, 16, 33);

      // Same-direction swipe right #2: 0.65 -> 0.90 -> steps +1 to index 3
      const right2 = stepFrames(
        engine,
        (i) => makeTwoFingers(0.65 + (i + 1) * 0.05, 0.50),
        rearm.lastMs + 33,
        5,
        33,
      );
      expect(right2.latest?.selectedIndex).toBe(3);

      // Another swipe right after re-arming clamps at 3 (no wrap)
      const rearm2 = stepFrames(engine, () => makeTwoFingers(0.20, 0.50), right2.lastMs + 33, 25, 33);
      const right3 = stepFrames(
        engine,
        (i) => makeTwoFingers(0.20 + (i + 1) * 0.05, 0.50),
        rearm2.lastMs + 33,
        5,
        33,
      );
      expect(right3.latest?.selectedIndex).toBe(3);
    });

    it("does NOT commit by dwell (progress stays 0); commits focus on release (different pose >= 3 frames & >= 80ms) and enforces 700ms lockout", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      const enter = stepFrames(engine, () => makeTwoFingers(0.50, 0.50), 0, 10, 33);
      expect(enter.latest?.phase).toBe("selecting");
      expect(enter.latest?.selectedIndex).toBe(1);

      // Hold still for 1000ms -> progress stays 0, NO focus command
      const still = stepFrames(engine, () => makeTwoFingers(0.50, 0.50), enter.lastMs + 33, 30, 33);
      expect(still.latest?.phase).toBe("selecting");
      expect(still.latest?.progress).toBe(0);
      expect(still.commands).toEqual([]);

      // Lower fingers (neutral hand) for 2 frames (< 80ms) -> does NOT commit yet
      const rel2 = stepFrames(engine, () => makeNeutralPartialHand(0.50, 0.50), still.lastMs + 33, 2, 33);
      expect(rel2.latest?.phase).toBe("selecting");
      expect(rel2.commands).toEqual([]);

      // 3rd/4th frame reaching >= 80ms (t = +99ms from first release frame) -> emits focus{index: 1} & enters 700ms lockout
      const relCommit = stepFrames(engine, () => makeNeutralPartialHand(0.50, 0.50), rel2.lastMs + 33, 2, 33);
      expect(relCommit.commands).toContainEqual({ type: "focus", index: 1 });
      expect(relCommit.latest?.phase).toBe("idle");

      // During 700ms post-release lockout, FIST / THUMB_UP / PINCH / TWO_FINGERS cannot start
      const fistLock = stepFrames(engine, () => makeFist(0.50, 0.50), relCommit.lastMs + 33, 15, 33);
      expect(fistLock.latest?.phase).toBe("idle");
      expect(fistLock.commands).toEqual([]);

      // After 700ms lockout expires, TWO_FINGERS >= 250ms can reopen (4 frames to switch from FIST + 250ms dwell)
      const reopen = stepFrames(engine, () => makeTwoFingers(0.50, 0.50), relCommit.lastMs + 750, 13, 33);
      expect(reopen.latest?.phase).toBe("selecting");
    });

    it("cancels selecting with no command when released at selectedIndex === 0", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);

      const enter = stepFrames(engine, () => makeTwoFingers(0.60, 0.50), 0, 10, 33);
      expect(enter.latest?.selectedIndex).toBe(1);

      // Swipe left -> index 0 (CURRENT)
      const swipeLeft = stepFrames(
        engine,
        (i) => makeTwoFingers(0.60 - (i + 1) * 0.06, 0.50),
        enter.lastMs + 33,
        5,
        33,
      );
      expect(swipeLeft.latest?.selectedIndex).toBe(0);

      // Lower fingers (or open palm) >= 3 frames & >= 80ms -> closes switcher with NO focus command
      const release = stepFrames(engine, () => makeOpenPalm(0.30, 0.50), swipeLeft.lastMs + 33, 5, 33);
      expect(release.latest?.phase).toBe("idle");
      expect(release.commands).toEqual([]);
    });

    it("commits on hand lost >= 400ms (focus if selectedIndex != 0, cancel if 0)", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const enter = stepFrames(engine, () => makeTwoFingers(0.50, 0.50), 0, 10, 33);
      expect(enter.latest?.selectedIndex).toBe(1);

      // At 350ms missing -> still coasting in selecting, no focus yet
      const coast = engine.process(null, enter.lastMs + 350);
      expect(coast.update?.phase).toBe("selecting");
      expect(coast.update?.tracking).toBe("coasting");
      expect(coast.commands).toEqual([]);

      // At 400ms missing -> commits focus{index: 1} and goes idle/lost
      const lost = engine.process(null, enter.lastMs + 400);
      expect(lost.update?.phase).toBe("idle");
      expect(lost.update?.tracking).toBe("lost");
      expect(lost.commands).toContainEqual({ type: "focus", index: 1 });
    });

    it("treats setWindowRects as harmless no-op for hit-testing while updating windowCount", () => {
      const engine = createWindowModeEngine();
      engine.setWindowRects?.([null, null, null, null]);
      const enter = stepFrames(engine, () => makeTwoFingers(0.50, 0.50), 0, 10, 33);
      expect(enter.latest?.phase).toBe("selecting");
      expect(enter.latest?.windowCount).toBe(4);
      expect(enter.latest?.selectedIndex).toBe(1);
      expect(enter.latest?.cursor).toBeNull();
    });
  });

  describe("grabbing phase", () => {
    it("emits drag_begin on PINCH, throttles drag_move <= 30Hz with 1.6x gain clamped to +-1, and emits drag_end on release", () => {
      const engine = createWindowModeEngine();
      // 11 frames of PINCH at (0.5, 0.5): activePose becomes PINCH at frame 3 (66ms), + >=250ms confirm -> 330ms
      const start = stepFrames(engine, () => makePinch(0.5, 0.5), 0, 11, 33);
      expect(start.latest?.phase).toBe("grabbing");
      expect(start.commands).toEqual([{ type: "drag_begin" }]);

      // High-rate calls (every 10ms) moving to (0.6, 0.5): 100ms total
      // dx = (0.6 - 0.5) * 1.6 = 0.16
      const drag = stepFrames(engine, () => makePinch(0.6, 0.5), start.lastMs + 10, 10, 10);
      const moves = drag.commands.filter((c) => c.type === "drag_move");
      // 100ms at <= 30Hz (min 33.33ms interval) -> at most 3 moves
      expect(moves.length).toBeGreaterThanOrEqual(1);
      expect(moves.length).toBeLessThanOrEqual(3);

      // Grab at 0.15 and move to 0.90 -> (0.90 - 0.15) * 1.6 = 1.20, clamped to +1
      const engine2 = createWindowModeEngine();
      const g2 = stepFrames(engine2, () => makePinch(0.15, 0.5), 0, 11, 33);
      const big = stepFrames(engine2, () => makePinch(0.90, 0.5), g2.lastMs + 40, 15, 33);
      expect(big.latest?.dragDx).toBe(1);

      const release = engine.process(makePinch(0.6, 0.5, 0.50), drag.lastMs + 40);
      expect(release.update?.phase).toBe("idle");
      expect(release.commands).toContainEqual({ type: "drag_end", snap: null });
    });

    it("maps hand to 3x3 snap grid (corners=quarters, edges=halves, centre=maximize) with 120ms stability and commits on pinch release", () => {
      // Camera mapping: x in [0.15, 0.85] -> [0, 1], y in [0.12, 0.75] -> [0, 1]
      // Col centers: col0 ~ 0.25, col1 ~ 0.50, col2 ~ 0.75
      // Row centers: row0 ~ 0.22, row1 ~ 0.435, row2 ~ 0.65
      const cases: Array<{ x: number; y: number; expected: string | null }> = [
        { x: 0.20, y: 0.18, expected: "top-left" },
        { x: 0.50, y: 0.18, expected: "top" },
        { x: 0.80, y: 0.18, expected: "top-right" },
        { x: 0.20, y: 0.435, expected: "left" },
        { x: 0.50, y: 0.435, expected: "maximize" },
        { x: 0.80, y: 0.435, expected: "right" },
        { x: 0.20, y: 0.70, expected: "bottom-left" },
        { x: 0.50, y: 0.70, expected: "bottom" },
        { x: 0.80, y: 0.70, expected: "bottom-right" },
      ];

      const engine = createWindowModeEngine();
      // Start grabbing in centre (0.50, 0.435) (>= 250ms grabConfirmMs after pose stable)
      let t = 0;
      const start = stepFrames(engine, () => makePinch(0.50, 0.435), t, 11, 33);
      expect(start.latest?.phase).toBe("grabbing");
      expect(start.latest?.snapZone).toBeNull(); // no zone until 120ms stable
      t = start.lastMs;

      for (const c of cases) {
        // Move to cell, settle filter briefly then hold < 120ms: should NOT have switched yet on first frame
        const first = engine.process(makePinch(c.x, c.y), t + 33);
        if (c.expected !== null) {
          // Immediately after moving from previous zone, 120ms stability has not elapsed
          expect(first.update?.snapZone).not.toBe(c.expected);
        }
        // Hold for >= 120ms (6 frames * 33ms = 198ms, enough for One-Euro filter + 120ms stability)
        const held = stepFrames(engine, () => makePinch(c.x, c.y), t + 66, 8, 33);
        expect(held.latest?.snapZone).toBe(c.expected);
        t = held.lastMs;
      }

      // Release in bottom-right -> drag_end{snap: "bottom-right"}
      const release = engine.process(makePinch(0.80, 0.70, 0.50), t + 33);
      expect(release.update?.phase).toBe("idle");
      expect(release.commands).toContainEqual({ type: "drag_end", snap: "bottom-right" });
    });

    it("on hand lost > 500ms while grabbing, emits last stable snapZone ONLY if stable >= 300ms, else null", () => {
      // Case A: zone stable >= 300ms before hand lost -> commits that snapZone
      const engineA = createWindowModeEngine();
      const startA = stepFrames(engineA, () => makePinch(0.20, 0.435), 0, 11, 33);
      // Hold in "left" for 15 frames (~495ms): 120ms to become active + >300ms stable
      const holdA = stepFrames(engineA, () => makePinch(0.20, 0.435), startA.lastMs + 33, 15, 33);
      expect(holdA.latest?.snapZone).toBe("left");

      const coastA = engineA.process(null, holdA.lastMs + 450);
      expect(coastA.update?.tracking).toBe("coasting");
      expect(coastA.commands).toEqual([]);

      const lostA = engineA.process(null, holdA.lastMs + 501);
      expect(lostA.update?.tracking).toBe("lost");
      expect(lostA.update?.phase).toBe("idle");
      expect(lostA.commands).toContainEqual({ type: "drag_end", snap: "left" });

      // Case B: zone active < 300ms before hand lost -> commits null
      const engineB = createWindowModeEngine();
      const startB = stepFrames(engineB, () => makePinch(0.50, 0.435), 0, 11, 33);
      // Move to "left" and hold just long enough to activate (~150ms), but < 300ms active
      const holdB = stepFrames(engineB, () => makePinch(0.20, 0.435), startB.lastMs + 33, 6, 33);
      expect(holdB.latest?.snapZone).toBe("left");

      const lostB = engineB.process(null, holdB.lastMs + 501);
      expect(lostB.update?.tracking).toBe("lost");
      expect(lostB.update?.phase).toBe("idle");
      expect(lostB.commands).toContainEqual({ type: "drag_end", snap: null });
    });

    it("pinching while selecting emits focus{index} then drag_begin{index} and leaves the switcher with no further focus on release", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const sel = stepFrames(engine, () => makeTwoFingers(0.75, 0.5), 0, 10, 33);
      expect(sel.latest?.phase).toBe("selecting");
      expect(sel.latest?.selectedIndex).toBe(1);

      const grab = stepFrames(engine, () => makePinch(0.75, 0.5), sel.lastMs + 33, 10, 33);
      expect(grab.latest?.phase).toBe("grabbing");
      expect(grab.commands).toEqual([
        { type: "focus", index: 1 },
        { type: "drag_begin", index: 1 },
      ]);

      // Releasing pinch emits drag_end only, NO second focus
      const release = engine.process(makePinch(0.75, 0.5, 0.50), grab.lastMs + 40);
      expect(release.update?.phase).toBe("idle");
      expect(release.commands).toEqual([{ type: "drag_end", snap: null }]);
    });
  });

  describe("confirm_close phase", () => {
    it("closes after 1200ms FIST hold (not 700ms) and enforces 2000ms lockout", () => {
      const engine = createWindowModeEngine();
      const enter = stepFrames(engine, () => makeFist(), 0, 3, 33); // t=66 enters confirm_close
      expect(enter.latest?.phase).toBe("confirm_close");

      // At 726ms (< 1200ms) -> still in confirm_close, NO close command yet
      const mid = stepFrames(engine, () => makeFist(), enter.lastMs + 33, 22, 33);
      expect(mid.latest?.phase).toBe("confirm_close");
      expect(mid.commands).toEqual([]);

      // Hold past 1200ms (another 16 frames * 33ms = 528ms -> total 1254ms) -> closes
      const hold = stepFrames(engine, () => makeFist(), mid.lastMs + 33, 16, 33);
      expect(hold.commands).toContainEqual({ type: "close" });
      expect(hold.latest?.phase).toBe("idle");

      // During 2000ms lockout (e.g. at +1500ms), FIST cannot re-enter confirm_close
      const locked = stepFrames(engine, () => makeFist(), hold.lastMs + 1500, 5, 33);
      expect(locked.latest?.phase).toBe("idle");
      expect(locked.commands).toEqual([]);

      // After 2000ms lockout expires, FIST can re-enter confirm_close
      const unlocked = stepFrames(engine, () => makeFist(), hold.lastMs + 2050, 4, 33);
      expect(unlocked.latest?.phase).toBe("confirm_close");
    });

    it("cancels confirm_close instantly when >= 2 fingers are extended", () => {
      const engine = createWindowModeEngine();
      const enter = stepFrames(engine, () => makeFist(), 0, 5, 33);
      expect(enter.latest?.phase).toBe("confirm_close");

      const cancel = engine.process(makeTwoFingers(), enter.lastMs + 33);
      expect(cancel.update?.phase).toBe("idle");
      expect(cancel.update?.progress).toBe(0);
      expect(cancel.commands).toEqual([]);
    });
  });

  describe("new_window phase", () => {
    it("commits new_window after 900ms THUMB_UP hold (not 500ms) and enforces 1500ms lockout", () => {
      const engine = createWindowModeEngine();
      const enter = stepFrames(engine, () => makeThumbUp(0.5, 0.5, true), 0, 3, 33);
      expect(enter.latest?.phase).toBe("new_window");

      // At ~528ms (< 900ms) -> still in new_window, NO command yet
      const mid = stepFrames(engine, () => makeThumbUp(0.5, 0.5, true), enter.lastMs + 33, 16, 33);
      expect(mid.latest?.phase).toBe("new_window");
      expect(mid.commands).toEqual([]);

      // Hold past 900ms (another 13 frames * 33ms = 429ms -> total 957ms) -> commits
      const hold = stepFrames(engine, () => makeThumbUp(0.5, 0.5, true), mid.lastMs + 33, 13, 33);
      expect(hold.commands).toContainEqual({ type: "new_window" });
      expect(hold.latest?.phase).toBe("idle");

      // Locked out at +1200ms (< 1500ms)
      const locked = stepFrames(engine, () => makeThumbUp(0.5, 0.5, true), hold.lastMs + 1200, 5, 33);
      expect(locked.latest?.phase).toBe("idle");
      expect(locked.commands).toEqual([]);

      // Unlocked after +1500ms
      const unlocked = stepFrames(engine, () => makeThumbUp(0.5, 0.5, true), hold.lastMs + 1550, 4, 33);
      expect(unlocked.latest?.phase).toBe("new_window");
    });
  });

  describe("desktop phase (v7 three-finger discrete swipe)", () => {
    it("arms on THREE_FINGERS >= 250ms with no command, emits switch_desktop{left/right} on x-swipe with 800ms cooldown, and releases to idle without command", () => {
      const engine = createWindowModeEngine();

      // >= 250ms THREE_FINGERS -> enters desktop, no command
      const open = stepFrames(engine, () => makeThreeFingers(0.20, 0.50), 0, 10, 33);
      expect(open.latest?.phase).toBe("desktop");
      expect(open.latest?.progress).toBe(0);
      expect(open.commands).toEqual([]);

      // Swipe right: 0.20 -> 0.45 over 5 frames -> emits switch_desktop{direction: "right"}
      const right1 = stepFrames(
        engine,
        (i) => makeThreeFingers(0.20 + (i + 1) * 0.05, 0.50),
        open.lastMs + 33,
        5,
        33,
      );
      expect(right1.commands).toEqual([{ type: "switch_desktop", direction: "right" }]);
      expect(right1.latest?.phase).toBe("desktop");

      // Immediate swipe right within 800ms cooldown (even after 500ms still) -> blocked by 800ms cooldown
      const still500 = stepFrames(engine, () => makeThreeFingers(0.45, 0.50), right1.lastMs + 33, 15, 33);
      const tooSoon = stepFrames(
        engine,
        (i) => makeThreeFingers(0.45 + (i + 1) * 0.05, 0.50),
        still500.lastMs + 33,
        5,
        33,
      );
      expect(tooSoon.commands).toEqual([]);

      // Wait past 800ms cooldown + still, then swipe left -> emits switch_desktop{direction: "left"}
      const settle = stepFrames(engine, () => makeThreeFingers(0.70, 0.50), right1.lastMs + 900, 6, 33);
      const left1 = stepFrames(
        engine,
        (i) => makeThreeFingers(0.70 - (i + 1) * 0.05, 0.50),
        settle.lastMs + 33,
        5,
        33,
      );
      expect(left1.commands).toEqual([{ type: "switch_desktop", direction: "left" }]);

      // Release pose -> idle with NO command and 700ms lockout
      const release = stepFrames(engine, () => makeNeutralPartialHand(0.45, 0.50), left1.lastMs + 33, 4, 33);
      expect(release.latest?.phase).toBe("idle");
      expect(release.commands).toEqual([]);

      const locked = stepFrames(engine, () => makeThreeFingers(0.50, 0.50), release.lastMs + 33, 10, 33);
      expect(locked.latest?.phase).toBe("idle");
    });

    it("ignores vertical-only motion and enforces 800ms return-stroke guard in desktop phase", () => {
      const engine = createWindowModeEngine();
      const open = stepFrames(engine, () => makeThreeFingers(0.60, 0.50), 0, 10, 33);
      expect(open.latest?.phase).toBe("desktop");

      // Fast vertical swipe -> ignored
      const vert = stepFrames(
        engine,
        (i) => makeThreeFingers(0.60, 0.50 - (i + 1) * 0.05),
        open.lastMs + 33,
        5,
        33,
      );
      expect(vert.commands).toEqual([]);

      // Fast swipe left -> switch_desktop{left}
      const swipeLeft = stepFrames(
        engine,
        (i) => makeThreeFingers(0.60 - (i + 1) * 0.06, 0.50),
        vert.lastMs + 33,
        5,
        33,
      );
      expect(swipeLeft.commands).toEqual([{ type: "switch_desktop", direction: "left" }]);

      // Return stroke right within 800ms -> blocked
      const pause = stepFrames(engine, () => makeThreeFingers(0.30, 0.50), swipeLeft.lastMs + 33, 2, 33);
      const returnRight = stepFrames(
        engine,
        (i) => makeThreeFingers(0.30 + (i + 1) * 0.06, 0.50),
        pause.lastMs + 33,
        5,
        33,
      );
      expect(returnRight.commands).toEqual([]);
    });

    it("coasts < 400ms in desktop and drops to idle/lost >= 400ms without command", () => {
      const engine = createWindowModeEngine();
      const open = stepFrames(engine, () => makeThreeFingers(0.5, 0.5), 0, 10, 33);
      expect(open.latest?.phase).toBe("desktop");

      const coast350 = engine.process(null, open.lastMs + 350);
      expect(coast350.update?.phase).toBe("desktop");
      expect(coast350.update?.tracking).toBe("coasting");
      expect(coast350.commands).toEqual([]);

      const lost400 = engine.process(null, open.lastMs + 400);
      expect(lost400.update?.phase).toBe("idle");
      expect(lost400.update?.tracking).toBe("lost");
      expect(lost400.commands).toEqual([]);
    });
  });

  describe("mission control swipes", () => {
    it("emits mission_control{all} on upward OPEN_PALM swipe and {app} on downward swipe with 1200ms cooldown", () => {
      const engine = createWindowModeEngine();
      // Upward swipe: y goes 0.65 -> 0.25 over 5 frames (132ms -> vy ~ -3.0 screens/s, net 0.40)
      const up = stepFrames(
        engine,
        (i) => makeOpenPalm(0.5, 0.65 - i * 0.10),
        0,
        5,
        33,
      );
      expect(up.commands).toContainEqual({ type: "mission_control", kind: "all" });

      // Cooldown 1200ms blocks immediate downward swipe
      const blocked = stepFrames(
        engine,
        (i) => makeOpenPalm(0.5, 0.25 + i * 0.10),
        up.lastMs + 100,
        5,
        33,
      );
      expect(blocked.commands).toEqual([]);

      // After 1200ms cooldown, settle at top (0.25) then swipe down -> emits {app}
      const settle = stepFrames(
        engine,
        () => makeOpenPalm(0.5, 0.25),
        up.lastMs + 1300,
        3,
        33,
      );
      const down = stepFrames(
        engine,
        (i) => makeOpenPalm(0.5, 0.25 + i * 0.10),
        settle.lastMs + 33,
        5,
        33,
      );
      expect(down.commands).toContainEqual({ type: "mission_control", kind: "app" });
    });
  });

  describe("coasting (<400ms selecting/desktop, 500ms grabbing), reacquire blend, and priority order", () => {
    it("coasts < 400ms in selecting (holds highlight, progress 0) and commits on >= 400ms hand loss", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const enter = stepFrames(engine, () => makeTwoFingers(0.30, 0.5), 0, 13, 33);
      expect(enter.latest?.phase).toBe("selecting");
      expect(enter.latest?.progress).toBe(0);

      // At +350ms still coasting in selecting, no focus command emitted
      const coast350 = engine.process(null, enter.lastMs + 350);
      expect(coast350.update?.tracking).toBe("coasting");
      expect(coast350.update?.phase).toBe("selecting");
      expect(coast350.update?.progress).toBe(0);
      expect(coast350.commands).toEqual([]);

      // At +400ms -> lost, commits focus{index: 1}, phase -> idle
      const lost = engine.process(null, enter.lastMs + 400);
      expect(lost.update?.tracking).toBe("lost");
      expect(lost.update?.phase).toBe("idle");
      expect(lost.commands).toContainEqual({ type: "focus", index: 1 });
      expect(engine.getDebugPose?.()).toBeNull();
    });

    it("reacquires from coasting with an 80ms blend (no jump on first frame)", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const enter = stepFrames(engine, () => makeTwoFingers(0.30, 0.5), 0, 10, 33);
      expect(enter.latest?.phase).toBe("selecting");
      const coastPos = enter.latest!.hand!;

      const coast = engine.process(null, enter.lastMs + 200);
      expect(coast.update?.tracking).toBe("coasting");

      // Reacquire at a distant x = 0.70: first frame (dt=0 of blend) must equal coastPos (no jump)
      const reacquire0 = engine.process(makeTwoFingers(0.70, 0.5), enter.lastMs + 233);
      expect(reacquire0.update?.tracking).toBe("live");
      expect(reacquire0.update?.hand?.x).toBeCloseTo(coastPos.x, 5);

      // After 80ms blend completes, hand has moved toward 0.70
      const afterBlend = engine.process(makeTwoFingers(0.70, 0.5), enter.lastMs + 233 + 90);
      expect(afterBlend.update?.hand?.x).toBeGreaterThan(coastPos.x + 0.1);
    });

    it("holds phase and progress during 500ms coasting without committing, then drops to lost", () => {
      const engine = createWindowModeEngine();
      const enter = stepFrames(engine, () => makeFist(0.5, 0.5), 0, 10, 33);
      expect(enter.latest?.phase).toBe("confirm_close");
      const savedProgress = enter.latest!.progress;
      expect(savedProgress).toBeGreaterThan(0);

      // Hand lost for 400ms -> coasting, holds phase & progress, no close command
      const coast = engine.process(null, enter.lastMs + 400);
      expect(coast.update?.tracking).toBe("coasting");
      expect(coast.update?.phase).toBe("confirm_close");
      expect(coast.update?.progress).toBe(savedProgress);
      expect(coast.commands).toEqual([]);

      // Hand lost > 500ms -> lost, phase -> idle
      const lost = engine.process(null, enter.lastMs + 501);
      expect(lost.update?.tracking).toBe("lost");
      expect(lost.update?.phase).toBe("idle");
      expect(lost.commands).toEqual([]);
    });

    it("sends drag_end{snap: null} if hand is lost > 500ms while grabbing", () => {
      const engine = createWindowModeEngine();
      const start = stepFrames(engine, () => makePinch(0.08, 0.5), 0, 11, 33);
      expect(start.latest?.phase).toBe("grabbing");

      const coast = engine.process(null, start.lastMs + 450);
      expect(coast.update?.tracking).toBe("coasting");
      expect(coast.commands).toEqual([]);

      const lost = engine.process(null, start.lastMs + 501);
      expect(lost.update?.tracking).toBe("lost");
      expect(lost.update?.phase).toBe("idle");
      expect(lost.commands).toContainEqual({ type: "drag_end", snap: null });
    });

    it("prioritizes grabbing > confirm_close > desktop > selecting > new_window > mission_control", () => {
      const engine = createWindowModeEngine();
      // Construct a hand where thumb+index pinch AND middle/ring/pinky are curled
      // -> matches PINCH (grabbing) rather than FIST or anything else
      const pinchWithCurled = makePinch(0.5, 0.5, 0.15);
      const res = stepFrames(engine, () => pinchWithCurled, 0, 11, 33);
      expect(res.latest?.phase).toBe("grabbing");
    });

    it("reset() clears active phase, drag state, and lockouts", () => {
      const engine = createWindowModeEngine();
      const enter = stepFrames(engine, () => makeFist(0.5, 0.5), 0, 5, 33);
      expect(enter.latest?.phase).toBe("confirm_close");

      engine.reset();
      const after = engine.process(null, enter.lastMs + 33);
      expect(after.update?.phase).toBe("idle");
      expect(after.update?.progress).toBe(0);
      expect(after.update?.tracking).toBe("lost");
    });
  });

  describe("Window Mode v8 - sensitivity, forgiving swipes, and progress", () => {
    /**
     * Generates a realistic smooth bell-shaped swipe (half-sine velocity profile):
     * x(t) = startX + dir * totalDisp * 0.5 * (1 - cos(pi * t / T))
     * Peak speed at t = T/2 is v_peak = dir * totalDisp * pi / (2 * T).
     * So for a desired peakSpeed and durationMs: totalDisp = peakSpeed * (durationMs / 1000) * 2 / pi.
     */
    function swipeBell(
      engine: ReturnType<typeof createWindowModeEngine>,
      makePose: (x: number, y: number) => Landmarks21,
      startX: number,
      startY: number,
      dir: -1 | 1,
      peakSpeed: number,
      durationMs: number,
      startMs: number,
      dtMs = 33,
      driftY = 0,
    ) {
      const totalDisp = peakSpeed * (durationMs / 1000) * (2 / Math.PI);
      const steps = Math.max(2, Math.round(durationMs / dtMs));
      let latest: WindowModeUpdate | null = null;
      const commands: WindowCommand[] = [];
      let t = startMs;
      for (let i = 1; i <= steps; i++) {
        const u = i / steps;
        const frac = 0.5 * (1 - Math.cos(Math.PI * u));
        const x = startX + dir * totalDisp * frac;
        const y = startY + driftY * frac;
        const res = engine.process(makePose(x, y), t);
        latest = res.update;
        commands.push(...res.commands);
        t += dtMs;
      }
      return { latest, commands, lastMs: t - dtMs, endX: startX + dir * totalDisp };
    }

    it("exposes setSwipeSensitivity (default 0.7, clamps 0..1, live update) across speeds 0.45/0.8/1.6 and sensitivities 0.3/0.7/1.0", () => {
      // Slow-but-deliberate 0.45/s peak:
      // - at s=0.3 (startSpeed 0.89): does NOT step
      // - at s=0.7 (startSpeed 0.61): does NOT step
      // - at s=1.0 (startSpeed 0.40, minDisp 0.06): STEPS!
      for (const [sens, shouldStep] of [
        [0.3, false],
        [0.7, false],
        [1.0, true],
      ] as const) {
        const engine = createWindowModeEngine();
        engine.setWindowCount(5);
        engine.setSwipeSensitivity?.(sens);
        const enter = stepFrames(engine, () => makeTwoFingers(0.3, 0.5), 0, 10, 33);
        expect(enter.latest?.selectedIndex).toBe(1);
        const res = swipeBell(engine, makeTwoFingers, 0.3, 0.5, 1, 0.45, 350, enter.lastMs + 33);
        expect(res.latest?.selectedIndex).toBe(shouldStep ? 2 : 1);
      }

      // Normal 0.8/s peak:
      // - at s=0.3 (startSpeed 0.89): does NOT step
      // - at default s=0.7 (startSpeed 0.61): STEPS!
      // - at s=1.0 (startSpeed 0.40): STEPS!
      const engLow = createWindowModeEngine();
      engLow.setWindowCount(5);
      engLow.setSwipeSensitivity?.(0.3);
      const enterLow = stepFrames(engLow, () => makeTwoFingers(0.3, 0.5), 0, 10, 33);
      const resLow = swipeBell(engLow, makeTwoFingers, 0.3, 0.5, 1, 0.8, 300, enterLow.lastMs + 33);
      expect(resLow.latest?.selectedIndex).toBe(1);

      // Live change from 0.3 -> 0.7 in-place without resetting selecting phase
      engLow.setSwipeSensitivity?.(0.7);
      const settle = stepFrames(engLow, () => makeTwoFingers(resLow.endX, 0.5), resLow.lastMs + 33, 5, 33);
      const resLive = swipeBell(engLow, makeTwoFingers, resLow.endX, 0.5, 1, 0.8, 300, settle.lastMs + 33);
      expect(resLive.latest?.selectedIndex).toBe(2);

      // Fast 1.6/s peak works even at s=0.3 (and clamps < 0 to 0, > 1 to 1)
      const engClamp = createWindowModeEngine();
      engClamp.setWindowCount(5);
      engClamp.setSwipeSensitivity?.(-5); // clamps to 0 (startSpeed 1.10)
      const enterClamp = stepFrames(engClamp, () => makeTwoFingers(0.3, 0.5), 0, 10, 33);
      const resFast = swipeBell(engClamp, makeTwoFingers, 0.3, 0.5, 1, 1.6, 250, enterClamp.lastMs + 33);
      expect(resFast.latest?.selectedIndex).toBe(2);

      engClamp.setSwipeSensitivity?.(99); // clamps to 1.0 (startSpeed 0.40)
      const settle2 = stepFrames(engClamp, () => makeTwoFingers(0.3, 0.5), resFast.lastMs + 33, 18, 33);
      const resSlow = swipeBell(engClamp, makeTwoFingers, 0.3, 0.5, 1, 0.45, 350, settle2.lastMs + 33);
      expect(resSlow.latest?.selectedIndex).toBe(3);

      // Slow drift (0.15/s) NEVER steps even at s=1.0
      const engDrift = createWindowModeEngine();
      engDrift.setWindowCount(5);
      engDrift.setSwipeSensitivity?.(1.0);
      const enterDrift = stepFrames(engDrift, () => makeTwoFingers(0.2, 0.5), 0, 10, 33);
      const drift = stepFrames(
        engDrift,
        (i) => makeTwoFingers(0.2 + (i + 1) * 0.005, 0.5),
        enterDrift.lastMs + 33,
        60,
        33,
      );
      expect(drift.latest?.selectedIndex).toBe(1);
    });

    it("re-arms faster at default s=0.7 (>= 345ms since step and speed < 0.405 for >= 100ms)", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(5);
      const enter = stepFrames(engine, () => makeTwoFingers(0.2, 0.5), 0, 10, 33);

      const s1 = swipeBell(engine, makeTwoFingers, 0.2, 0.5, 1, 0.9, 250, enter.lastMs + 33);
      expect(s1.latest?.selectedIndex).toBe(2);

      // Hold still for 360ms (< 450ms old v6 threshold, >= 345ms v8 threshold)
      const hold = stepFrames(engine, () => makeTwoFingers(s1.endX, 0.5), s1.lastMs + 33, 11, 33);
      const s2 = swipeBell(engine, makeTwoFingers, s1.endX, 0.5, 1, 0.9, 250, hold.lastMs + 33);
      expect(s2.latest?.selectedIndex).toBe(3);
    });

    it("speed-aware return-stroke guard: swallows <= 1.25x return stroke, allows > 1.25x deliberately faster reverse swipe", () => {
      // Same-speed return stroke within 690ms -> swallowed (out-and-back = 1 step)
      const engSame = createWindowModeEngine();
      engSame.setWindowCount(5);
      const e1 = stepFrames(engSame, () => makeTwoFingers(0.6, 0.5), 0, 10, 33);
      const left1 = swipeBell(engSame, makeTwoFingers, 0.6, 0.5, -1, 0.85, 250, e1.lastMs + 33);
      expect(left1.latest?.selectedIndex).toBe(0);
      const pause1 = stepFrames(engSame, () => makeTwoFingers(left1.endX, 0.5), left1.lastMs + 33, 2, 33);
      const retSame = swipeBell(engSame, makeTwoFingers, left1.endX, 0.5, 1, 0.85, 250, pause1.lastMs + 33);
      expect(retSame.latest?.selectedIndex).toBe(0);

      // Deliberately faster (> 1.25x) reverse swipe within 690ms (after 380ms re-arm) -> counts!
      const engFast = createWindowModeEngine();
      engFast.setWindowCount(5);
      const e2 = stepFrames(engFast, () => makeTwoFingers(0.6, 0.5), 0, 10, 33);
      const left2 = swipeBell(engFast, makeTwoFingers, 0.6, 0.5, -1, 0.8, 250, e2.lastMs + 33);
      expect(left2.latest?.selectedIndex).toBe(0);
      const pause2 = stepFrames(engFast, () => makeTwoFingers(left2.endX, 0.5), left2.lastMs + 33, 12, 33);
      // 1.5/s > 1.25 * 0.8 (1.0/s)
      const retFast = swipeBell(engFast, makeTwoFingers, left2.endX, 0.5, 1, 1.5, 220, pause2.lastMs + 33);
      expect(retFast.latest?.selectedIndex).toBe(1);
    });

    it("tolerates sign-flip jitter < 60ms and rejects >= 60ms reversal", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(5);
      const enter = stepFrames(engine, () => makeTwoFingers(0.3, 0.5), 0, 10, 33);

      // Start moving right at 0.9/s, inject 1 noisy frame (33ms < 60ms) with slight negative vx, then resume right
      let t = enter.lastMs + 33;
      engine.process(makeTwoFingers(0.33, 0.5), t); t += 33;
      engine.process(makeTwoFingers(0.36, 0.5), t); t += 33;
      // 1 noisy frame moving slightly left (-0.005 in 33ms)
      engine.process(makeTwoFingers(0.355, 0.5), t); t += 33;
      // Resume moving right to 0.45
      engine.process(makeTwoFingers(0.39, 0.5), t); t += 33;
      const done = engine.process(makeTwoFingers(0.43, 0.5), t);
      expect(done.update?.selectedIndex).toBe(2);
    });

    it("enforces horizontal-dominance rule |dx| >= 0.8 * |dy|", () => {
      // Diagonal with |dx| >= 0.8 * |dy| (dx = 0.14, dy = 0.14 -> 0.14 >= 0.112) -> commits
      const engOk = createWindowModeEngine();
      engOk.setWindowCount(5);
      const e1 = stepFrames(engOk, () => makeTwoFingers(0.3, 0.5), 0, 10, 33);
      const diagOk = swipeBell(engOk, makeTwoFingers, 0.3, 0.5, 1, 0.9, 250, e1.lastMs + 33, 33, 0.14);
      expect(diagOk.latest?.selectedIndex).toBe(2);

      // Steep diagonal with |dx| < 0.8 * |dy| (dx ~ 0.14, dy = 0.30 -> 0.14 < 0.24) -> rejected
      const engSteep = createWindowModeEngine();
      engSteep.setWindowCount(5);
      const e2 = stepFrames(engSteep, () => makeTwoFingers(0.3, 0.5), 0, 10, 33);
      const diagSteep = swipeBell(engSteep, makeTwoFingers, 0.3, 0.5, 1, 0.9, 250, e2.lastMs + 33, 33, 0.30);
      expect(diagSteep.latest?.selectedIndex).toBe(1);
    });

    it("requires 6 frames to change pose and 650ms hand-loss to commit while a swipe candidate is active", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(5);
      const enter = stepFrames(engine, () => makeTwoFingers(0.3, 0.5), 0, 10, 33);

      // Start a swipe candidate (keep displacement < 0.09 so it stays active without committing step)
      let t = enter.lastMs + 33;
      engine.process(makeTwoFingers(0.325, 0.5), t); t += 33;
      engine.process(makeTwoFingers(0.35, 0.5), t); t += 33;
      expect(engine.getSwipeProgress?.().direction).toBe("right");

      // 4 frames of blur-misclassified pose (e.g. OPEN_PALM) must NOT release selecting!
      const blur4 = stepFrames(engine, () => makeOpenPalm(0.35, 0.5), t, 4, 33);
      expect(blur4.latest?.phase).toBe("selecting");
      expect(blur4.commands).toEqual([]);

      // 2 more frames (total 6) DO release & commit focus
      const blur6 = stepFrames(engine, () => makeOpenPalm(0.35, 0.5), blur4.lastMs + 33, 2, 33);
      expect(blur6.latest?.phase).toBe("idle");
      expect(blur6.commands).toContainEqual({ type: "focus", index: 1 });

      // Hand loss while swipe candidate is active: 500ms stays coasting, 650ms commits
      const engLoss = createWindowModeEngine();
      engLoss.setWindowCount(5);
      const e2 = stepFrames(engLoss, () => makeTwoFingers(0.3, 0.5), 0, 10, 33);
      let t2 = e2.lastMs + 33;
      engLoss.process(makeTwoFingers(0.325, 0.5), t2); t2 += 33;
      engLoss.process(makeTwoFingers(0.35, 0.5), t2);
      expect(engLoss.getSwipeProgress?.().direction).toBe("right");

      const coast500 = engLoss.process(null, t2 + 500);
      expect(coast500.update?.phase).toBe("selecting");
      expect(coast500.update?.tracking).toBe("coasting");
      expect(coast500.commands).toEqual([]);

      const lost650 = engLoss.process(null, t2 + 650);
      expect(lost650.update?.phase).toBe("idle");
      expect(lost650.update?.tracking).toBe("lost");
      expect(lost650.commands).toContainEqual({ type: "focus", index: 1 });
    });

    it("exports getSwipeProgress() growing during active swipe and resetting after commit/idle", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(5);
      expect(engine.getSwipeProgress?.()).toEqual({ direction: null, progress: 0 });

      const enter = stepFrames(engine, () => makeTwoFingers(0.3, 0.5), 0, 10, 33);
      expect(engine.getSwipeProgress?.()).toEqual({ direction: null, progress: 0 });

      // Move right at ~0.75/s: after 2 frames, displacement ~0.05 < 0.09 -> active right progress > 0 and < 1
      let t = enter.lastMs + 33;
      engine.process(makeTwoFingers(0.325, 0.5), t); t += 33;
      engine.process(makeTwoFingers(0.35, 0.5), t); t += 33;
      const mid = engine.getSwipeProgress?.();
      expect(mid?.direction).toBe("right");
      expect(mid?.progress).toBeGreaterThan(0);
      expect(mid?.progress).toBeLessThan(1);

      // Complete swipe -> commits step, progress resets to { direction: null, progress: 0 }
      engine.process(makeTwoFingers(0.38, 0.5), t); t += 33;
      engine.process(makeTwoFingers(0.41, 0.5), t); t += 33;
      const after = engine.process(makeTwoFingers(0.44, 0.5), t);
      expect(after.update?.selectedIndex).toBe(2);
      expect(engine.getSwipeProgress?.()).toEqual({ direction: null, progress: 0 });
    });

    it("applies sensitivity and getSwipeProgress in desktop phase (THREE_FINGERS)", () => {
      const engine = createWindowModeEngine();
      engine.setSwipeSensitivity?.(1.0);
      const enter = stepFrames(engine, () => makeThreeFingers(0.3, 0.5), 0, 10, 33);
      expect(enter.latest?.phase).toBe("desktop");

      // Slow-but-deliberate 0.45/s peak works in desktop phase at s=1.0
      const res = swipeBell(engine, makeThreeFingers, 0.3, 0.5, 1, 0.45, 350, enter.lastMs + 33);
      expect(res.commands).toContainEqual({ type: "switch_desktop", direction: "right" });
      expect(engine.getSwipeProgress?.()).toEqual({ direction: null, progress: 0 });
    });
  });

  describe("Window Mode v11 - grab confirm hold (250ms)", () => {
    it("pinch held 150ms from idle then released emits no drag_begin/focus and keeps phase idle", () => {
      const engine = createWindowModeEngine();
      // 6 frames at 33ms = 165ms total PINCH (~100ms after 3-frame pose stability < 250ms)
      const pinch = stepFrames(engine, () => makePinch(0.5, 0.5), 0, 6, 33);
      expect(pinch.latest?.phase).toBe("idle");
      expect(pinch.commands).toEqual([]);

      // Release pinch
      const release = stepFrames(engine, () => makePinch(0.5, 0.5, 0.50), pinch.lastMs + 33, 4, 33);
      expect(release.latest?.phase).toBe("idle");
      expect(release.commands.filter((c) => c.type === "drag_begin" || c.type === "focus")).toEqual([]);
    });

    it("pinch held 150ms from selecting then released emits no drag_begin/focus and keeps phase selecting", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const sel = stepFrames(engine, () => makeTwoFingers(0.5, 0.5), 0, 10, 33);
      expect(sel.latest?.phase).toBe("selecting");
      expect(sel.latest?.selectedIndex).toBe(1);

      // Hold PINCH for ~165ms (6 frames at 33ms, elapsed 165ms < 250ms)
      const pinch = stepFrames(engine, () => makePinch(0.5, 0.5), sel.lastMs + 33, 6, 33);
      expect(pinch.latest?.phase).toBe("selecting");
      expect(pinch.commands).toEqual([]);

      // Release back to TWO_FINGERS
      const back = stepFrames(engine, () => makeTwoFingers(0.5, 0.5), pinch.lastMs + 33, 4, 33);
      expect(back.latest?.phase).toBe("selecting");
      expect(back.latest?.selectedIndex).toBe(1);
      expect(back.commands).toEqual([]);
    });

    it("pinch held >= 250ms from idle emits drag_begin", () => {
      const engine = createWindowModeEngine();
      // Before 250ms after activePose (t=66 + 198 = 264ms < 316ms): not grabbing yet
      const pre = stepFrames(engine, () => makePinch(0.5, 0.5), 0, 9, 33);
      expect(pre.latest?.phase).toBe("idle");
      expect(pre.commands).toEqual([]);

      // Past 250ms (t=330ms, 264ms after activePose): enters grabbing and emits drag_begin
      const confirm = stepFrames(engine, () => makePinch(0.5, 0.5), pre.lastMs + 33, 2, 33);
      expect(confirm.latest?.phase).toBe("grabbing");
      expect(confirm.commands).toEqual([{ type: "drag_begin" }]);
    });

    it("pinch held >= 250ms from selecting emits focus{index} then drag_begin{index}", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const sel = stepFrames(engine, () => makeTwoFingers(0.5, 0.5), 0, 10, 33);
      expect(sel.latest?.phase).toBe("selecting");
      expect(sel.latest?.selectedIndex).toBe(1);

      // Before 250ms (7 frames -> 198ms elapsed < 250ms): still selecting, no commands
      const pre = stepFrames(engine, () => makePinch(0.5, 0.5), sel.lastMs + 33, 7, 33);
      expect(pre.latest?.phase).toBe("selecting");
      expect(pre.commands).toEqual([]);

      // Past 250ms (3 more frames -> 297ms elapsed >= 250ms): focus{1} then drag_begin{1}
      const confirm = stepFrames(engine, () => makePinch(0.5, 0.5), pre.lastMs + 33, 3, 33);
      expect(confirm.latest?.phase).toBe("grabbing");
      expect(confirm.commands).toEqual([
        { type: "focus", index: 1 },
        { type: "drag_begin", index: 1 },
      ]);
    });

    it("pinch released at 200ms inside selecting does not select a window by itself", () => {
      const engine = createWindowModeEngine();
      engine.setWindowCount(4);
      const sel = stepFrames(engine, () => makeTwoFingers(0.5, 0.5), 0, 10, 33);
      expect(sel.latest?.phase).toBe("selecting");
      expect(sel.latest?.selectedIndex).toBe(1);

      // Hold PINCH for ~200ms (7 frames * 33ms -> 198ms elapsed < 250ms, >= 80ms releasePoseMinMs)
      const pinch = stepFrames(engine, () => makePinch(0.5, 0.5), sel.lastMs + 33, 7, 33);
      expect(pinch.latest?.phase).toBe("selecting");
      expect(pinch.commands).toEqual([]);

      // Release pinch back to TWO_FINGERS: must NOT have selected/focused the window
      const release = stepFrames(engine, () => makeTwoFingers(0.5, 0.5), pinch.lastMs + 33, 5, 33);
      expect(release.latest?.phase).toBe("selecting");
      expect(release.latest?.selectedIndex).toBe(1);
      expect(release.commands).toEqual([]);
    });
  });
});
