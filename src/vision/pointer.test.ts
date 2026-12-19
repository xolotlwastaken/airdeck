import { describe, expect, it } from "vitest";
import type { Landmarks21 } from "../contracts/gestures";
import { createPointerEngine } from "./pointer";
import { makeFist, makeOpenPalm, makePeace, makePinch } from "./testHelpers";

/**
 * Builds a pointing hand (index extended, middle/ring/pinky/thumb curled)
 * with the thumb-tip/index-tip midpoint (the cursor anchor) at the exact given (tipX, tipY).
 */
function makePointingHand(
  tipX: number,
  tipY: number,
  opts: { wristY?: number; pinchRatio?: number } = {},
): Landmarks21 {
  const base = makeOpenPalm({ wristX: tipX, wristY: opts.wristY ?? tipY + 0.35 }).map((p) => ({
    ...p,
  }));

  // Curl middle (12), ring (16), pinky (20) so pose is pointing (not OPEN_PALM / PEACE / FIST)
  const wrist = base[0];
  for (const [mcp, pip, dip, tip] of [
    [9, 10, 11, 12],
    [13, 14, 15, 16],
    [17, 18, 19, 20],
  ]) {
    base[dip] = {
      x: (base[pip].x + base[mcp].x) / 2,
      y: (base[pip].y + base[mcp].y) / 2,
      z: 0,
    };
    base[tip] = {
      x: wrist.x + (base[mcp].x - wrist.x) * 0.7,
      y: wrist.y + (base[mcp].y - wrist.y) * 0.7,
      z: 0,
    };
  }

  // Place index tip (8) at exact (tipX, tipY), and ensure index is extended relative to PIP (6)
  base[5] = { x: tipX, y: tipY + 0.17, z: 0 };
  base[6] = { x: tipX, y: tipY + 0.10, z: 0 };
  base[7] = { x: tipX, y: tipY + 0.05, z: 0 };
  base[8] = { x: tipX, y: tipY, z: 0 };

  // Set thumb tip (4) according to desired pinchRatio (default 0.60 = not pinching)
  const handSize = Math.hypot(base[9].x - base[0].x, base[9].y - base[0].y);
  const ratio = opts.pinchRatio ?? 0.60;
  base[3] = { x: tipX - handSize * 0.35, y: tipY + 0.12, z: 0 };
  base[4] = { x: tipX - ratio * handSize, y: tipY, z: 0 };

  // The cursor anchors on the midpoint of thumb tip (4) and index tip (8): translate the whole
  // hand so that midpoint sits exactly on the requested (tipX, tipY).
  const dx = tipX - (base[4].x + base[8].x) / 2;
  const dy = tipY - (base[4].y + base[8].y) / 2;
  return base.map((q) => ({ ...q, x: q.x + dx, y: q.y + dy }));
}

describe("pointer engine", () => {
  it("returns null update and no commands when no hand has been seen", () => {
    const engine = createPointerEngine();
    const res = engine.process(null, 100);
    expect(res.update).toBeNull();
    expect(res.commands).toEqual([]);
  });

  it("maps active region x in [0.12, 0.88], y in [0.10, 0.60] linearly to [0, 1] and clamps", () => {
    const engine = createPointerEngine();

    // Top-left of active region -> (0, 0)
    const topLeft = engine.process(makePointingHand(0.12, 0.10), 100);
    expect(topLeft.update?.x).toBe(0);
    expect(topLeft.update?.y).toBe(0);
    expect(topLeft.update?.active).toBe(true);
    expect(topLeft.update?.phase).toBe("hover");

    // Reset and test center of active region -> (0.5, 0.5)
    engine.reset();
    const center = engine.process(makePointingHand(0.50, 0.35), 100);
    expect(center.update?.x).toBeCloseTo(0.5, 5);
    expect(center.update?.y).toBeCloseTo(0.5, 5);

    // Reset and test interior position (unchanged apart from region rescale)
    engine.reset();
    const interior = engine.process(makePointingHand(0.12 + 0.25 * 0.76, 0.10 + 0.75 * 0.50), 100);
    expect(interior.update?.x).toBeCloseTo(0.25, 5);
    expect(interior.update?.y).toBeCloseTo(0.75, 5);

    // Reset and test bottom-right of active region -> (1, 1)
    engine.reset();
    const bottomRight = engine.process(makePointingHand(0.88, 0.60, { wristY: 0.95 }), 100);
    expect(bottomRight.update?.x).toBe(1);
    expect(bottomRight.update?.y).toBe(1);

    // Reset and test clamping outside active region
    engine.reset();
    const clampedMin = engine.process(makePointingHand(0.05, 0.05), 100);
    expect(clampedMin.update?.x).toBe(0);
    expect(clampedMin.update?.y).toBe(0);

    engine.reset();
    const clampedMax = engine.process(makePointingHand(0.95, 0.70, { wristY: 0.96 }), 100);
    expect(clampedMax.update?.x).toBe(1);
    expect(clampedMax.update?.y).toBe(1);
  });

  it("snaps coordinates within 0.025 of 0 or 1 with 0.04 hysteresis and matches move command to update", () => {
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

    // 1. Interior position (0.5, 0.5) is not snapped
    const mid = engine.process(makePointingHand(toCamX(0.5), toCamY(0.5)), 0);
    expect(mid.update?.x).toBeCloseTo(0.5, 4);
    expect(mid.update?.y).toBeCloseTo(0.5, 4);

    // 2. Enter within 0.025 of 0 (x=0.02) and 1 (y=0.98) -> snaps to exact 0 and 1
    const snapIn = engine.process(makePointingHand(toCamX(0.02), toCamY(0.98)), 100);
    expect(snapIn.update?.x).toBe(0);
    expect(snapIn.update?.y).toBe(1);
    const snapMove = snapIn.commands.find((c) => c.type === "move");
    expect(snapMove).toEqual({ type: "move", x: 0, y: 1 });

    // 3. Move to 0.035 / 0.965 (inside 0.04 hysteresis) -> stays snapped at 0 and 1, no move emitted
    const holdInHyst = engine.process(makePointingHand(toCamX(0.035), toCamY(0.965)), 200);
    expect(holdInHyst.update?.x).toBe(0);
    expect(holdInHyst.update?.y).toBe(1);
    expect(holdInHyst.commands.filter((c) => c.type === "move")).toEqual([]);

    // 4. Move past 0.04 hysteresis (x=0.05, y=0.95) -> leaves edge
    const leaveEdge = engine.process(makePointingHand(toCamX(0.05), toCamY(0.95)), 300);
    expect(leaveEdge.update!.x).toBeCloseTo(0.05, 3);
    expect(leaveEdge.update!.y).toBeCloseTo(0.95, 3);
    const leaveMove = leaveEdge.commands.find((c) => c.type === "move");
    expect(leaveMove).toEqual({
      type: "move",
      x: leaveEdge.update!.x,
      y: leaveEdge.update!.y,
    });

    // 5. Move back to 0.03 / 0.97 (between 0.025 and 0.04) -> does NOT re-snap
    const noResnap = engine.process(makePointingHand(toCamX(0.03), toCamY(0.97)), 400);
    expect(noResnap.update!.x).toBeGreaterThan(0.025);
    expect(noResnap.update!.x).toBeLessThan(0.04);
    expect(noResnap.update!.y).toBeGreaterThan(0.96);
    expect(noResnap.update!.y).toBeLessThan(0.975);
  });

  it("applies dedicated One-Euro smoothing to fingertip position", () => {
    const engine = createPointerEngine();

    // Moderate move (< 0.4 screen/s so acceleration gain = 1.0)
    const p1 = engine.process(makePointingHand(0.50, 0.425), 0);
    const p2 = engine.process(makePointingHand(0.51, 0.425), 100);

    expect(p1.update).not.toBeNull();
    expect(p2.update).not.toBeNull();
    const rawTargetX = (0.51 - 0.12) / 0.76;
    expect(p2.update!.x).toBeGreaterThan(p1.update!.x);
    expect(p2.update!.x).toBeLessThan(rawTargetX);
  });

  it("throttles pointer_move to <= 60 Hz and ignores sub-pixel jitter (< 1 px)", () => {
    const engine = createPointerEngine();

    // First frame emits initial move
    const r1 = engine.process(makePointingHand(0.50, 0.40), 1000);
    expect(r1.commands).toHaveLength(1);
    expect(r1.commands[0].type).toBe("move");

    // 8 ms later (125 Hz > 60 Hz) with large movement -> throttled (no move command)
    const r2 = engine.process(makePointingHand(0.60, 0.40), 1008);
    expect(r2.commands).toEqual([]);

    // 17 ms after first frame (>= 16.67 ms) -> move emitted
    const r3 = engine.process(makePointingHand(0.60, 0.40), 1017);
    expect(r3.commands).toHaveLength(1);
    expect(r3.commands[0].type).toBe("move");

    // Reset to settled position at (0.60, 0.40), then test tiny sub-pixel jitter (< 1 px)
    engine.reset();
    engine.process(makePointingHand(0.60, 0.40), 2000);
    const r4 = engine.process(makePointingHand(0.60005, 0.40005), 2050);
    expect(r4.commands).toEqual([]);
  });

  it("coasts on FIST, wrist.y >= 0.97, and confidence < 0.35, then resumes on valid hand", () => {
    const engine = createPointerEngine();

    // Establish active hand first (wristY=0.95 is allowed under maxWristY=0.97)
    const valid = engine.process(makePointingHand(0.50, 0.40, { wristY: 0.95 }), 100);
    expect(valid.update?.active).toBe(true);
    expect(valid.update?.tracking).toBe("live");

    // FIST guard -> enters coasting (within 600ms)
    const fistRes = engine.process(makeFist({ wristX: 0.5, wristY: 0.6 }), 133);
    expect(fistRes.update?.active).toBe(true);
    expect(fistRes.update?.tracking).toBe("coasting");
    expect(fistRes.commands).toEqual([]);

    // wrist.y >= 0.97 guard -> stays coasting
    const lowWristRes = engine.process(makePointingHand(0.50, 0.55, { wristY: 0.97 }), 166);
    expect(lowWristRes.update?.active).toBe(true);
    expect(lowWristRes.update?.tracking).toBe("coasting");
    expect(lowWristRes.commands).toEqual([]);

    // confidence < 0.35 guard -> stays coasting
    const lowConfRes = engine.process(makePointingHand(0.50, 0.40), 200, { confidence: 0.34 });
    expect(lowConfRes.update?.active).toBe(true);
    expect(lowConfRes.update?.tracking).toBe("coasting");
    expect(lowConfRes.commands).toEqual([]);

    // Valid open palm resumes live tracking
    const openRes = engine.process(makeOpenPalm({ wristX: 0.5, wristY: 0.6 }), 233, {
      confidence: 0.85,
    });
    expect(openRes.update?.active).toBe(true);
    expect(openRes.update?.tracking).toBe("live");
  });

  it("enforces pinch hysteresis: enter < 0.28, stay in [0.28, 0.40], exit > 0.40", () => {
    const engine = createPointerEngine();

    // Ratio 0.34 from hover -> does NOT enter pinch
    const midHover = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.34 }), 100);
    expect(midHover.update?.phase).toBe("hover");
    expect(midHover.commands.some((c) => c.type === "button")).toBe(false);

    // Ratio 0.24 -> enters pinch, emits down
    const enter = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.24 }), 133);
    expect(enter.update?.phase).toBe("pressed");
    expect(enter.commands).toContainEqual({ type: "button", button: "left", action: "down" });

    // Ratio 0.36 while active -> stays pressed (hysteresis)
    const stay = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.36 }), 166);
    expect(stay.update?.phase).toBe("pressed");
    expect(stay.commands.some((c) => c.type === "button")).toBe(false);

    // Ratio 0.42 (> 0.40) -> exits pinch, emits up
    const exit = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.42 }), 200);
    expect(exit.update?.phase).toBe("hover");
    expect(exit.commands).toContainEqual({ type: "button", button: "left", action: "up" });
  });

  it("freezes cursor at the 80ms-earlier position on pinch enter to prevent click drift", () => {
    const engine = createPointerEngine();

    // Move hand across 0, 20, 40, 60, 80, 100 ms
    const at0 = engine.process(makePointingHand(0.30, 0.40), 0);
    const at20 = engine.process(makePointingHand(0.35, 0.40), 20);
    engine.process(makePointingHand(0.45, 0.40), 40);
    engine.process(makePointingHand(0.55, 0.40), 60);
    engine.process(makePointingHand(0.65, 0.40), 80);

    expect(at0.update).not.toBeNull();
    expect(at20.update).not.toBeNull();
    const expectedFrozenX = at20.update!.x;
    const expectedFrozenY = at20.update!.y;

    // At t=100, hand pinches while fingertip has drifted to x=0.75
    const pinchEnter = engine.process(makePointingHand(0.75, 0.40, { pinchRatio: 0.20 }), 100);
    expect(pinchEnter.update?.phase).toBe("pressed");
    expect(pinchEnter.update?.x).toBeCloseTo(expectedFrozenX, 5);
    expect(pinchEnter.update?.y).toBeCloseTo(expectedFrozenY, 5);

    // Should move back to frozen position BEFORE emitting down
    const moveIdx = pinchEnter.commands.findIndex((c) => c.type === "move");
    const downIdx = pinchEnter.commands.findIndex(
      (c) => c.type === "button" && c.action === "down",
    );
    expect(moveIdx).toBeGreaterThanOrEqual(0);
    expect(downIdx).toBeGreaterThan(moveIdx);
    const moveCmd = pinchEnter.commands[moveIdx];
    if (moveCmd.type === "move") {
      expect(moveCmd.x).toBeCloseTo(expectedFrozenX, 5);
      expect(moveCmd.y).toBeCloseTo(expectedFrozenY, 5);
    }

    // While pressed (< 300ms), cursor stays frozen even if finger moves
    const stillPressed = engine.process(makePointingHand(0.80, 0.50, { pinchRatio: 0.20 }), 250);
    expect(stillPressed.update?.phase).toBe("pressed");
    expect(stillPressed.update?.x).toBeCloseTo(expectedFrozenX, 5);
    expect(stillPressed.commands).toEqual([]);
  });

  it("treats pinch < 300ms as click and >= 300ms as dragging with 0.004 movement threshold", () => {
    const engine = createPointerEngine();

    // Hover at (0.50, 0.40)
    const hover = engine.process(makePointingHand(0.50, 0.40), 100);
    const frozenX = hover.update!.x;

    // Pinch enter at t=200 (80ms earlier is t=100)
    const enter = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.20 }), 200);
    expect(enter.update?.phase).toBe("pressed");

    // Held 300ms (t=500) with no movement -> phase becomes "dragging", no move yet
    const dragStart = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.20 }), 500);
    expect(dragStart.update?.phase).toBe("dragging");
    expect(dragStart.commands).toEqual([]);

    // Tiny movement (< 0.004 screen-normalized) -> still locked at frozenX
    const smallMove = engine.process(makePointingHand(0.501, 0.40, { pinchRatio: 0.20 }), 533);
    expect(smallMove.update?.phase).toBe("dragging");
    expect(smallMove.update?.x).toBeCloseTo(frozenX, 5);
    expect(smallMove.commands).toEqual([]);

    // Large movement (>= 0.004 screen-normalized) -> cursor follows again
    const bigMove = engine.process(makePointingHand(0.65, 0.40, { pinchRatio: 0.20 }), 566);
    expect(bigMove.update?.phase).toBe("dragging");
    expect(bigMove.update!.x).toBeGreaterThan(frozenX + 0.004);
    expect(bigMove.commands.some((c) => c.type === "move")).toBe(true);

    // Release -> emits up, returns to hover
    const release = engine.process(makePointingHand(0.65, 0.40, { pinchRatio: 0.50 }), 600);
    expect(release.update?.phase).toBe("hover");
    expect(release.commands).toContainEqual({ type: "button", button: "left", action: "up" });
  });

  it("emits down/up/down/up naturally for double-click within 400ms", () => {
    const engine = createPointerEngine();

    engine.process(makePointingHand(0.50, 0.40), 0);

    const d1 = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.20 }), 100);
    const u1 = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.50 }), 150);
    const d2 = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.20 }), 250);
    const u2 = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.50 }), 300);

    expect(d1.commands).toContainEqual({ type: "button", button: "left", action: "down" });
    expect(u1.commands).toContainEqual({ type: "button", button: "left", action: "up" });
    expect(d2.commands).toContainEqual({ type: "button", button: "left", action: "down" });
    expect(u2.commands).toContainEqual({ type: "button", button: "left", action: "up" });
  });

  it("sends safety up if hand is lost > 600ms while pressed or dragging, and only once", () => {
    const engine = createPointerEngine();

    engine.process(makePinch({ wristX: 0.5, wristY: 0.6, pinchRatio: 0.60 }), 100);
    const down = engine.process(makePointingHand(0.50, 0.40, { pinchRatio: 0.20 }), 133);
    expect(down.update?.phase).toBe("pressed");

    // Lost for 500ms (<= 600ms): coasting active=true, no safety up yet
    const lost500 = engine.process(null, 633);
    expect(lost500.update?.active).toBe(true);
    expect(lost500.update?.tracking).toBe("coasting");
    expect(lost500.commands).toEqual([]);

    // Lost for 601ms (> 600ms): safety up emitted, active=false, phase -> hover
    const lost601 = engine.process(null, 734);
    expect(lost601.update?.active).toBe(false);
    expect(lost601.update?.phase).toBe("hover");
    expect(lost601.commands).toEqual([{ type: "button", button: "left", action: "up" }]);

    // Subsequent null frame: no duplicate up
    const lost800 = engine.process(null, 933);
    expect(lost800.commands).toEqual([]);
  });
});

describe("pointer engine v2", () => {
  it("supports smoothing config and setSmoothing(s) live without resetting state", () => {
    const engine = createPointerEngine({ smoothing: 0.0 });
    const p1 = engine.process(makePointingHand(0.50, 0.425), 0);
    expect(p1.update?.tracking).toBe("live");

    engine.setSmoothing(1.0);
    // Should continue smoothly from previous state without resetting
    const p2 = engine.process(makePointingHand(0.52, 0.425), 50);
    expect(p2.update?.active).toBe(true);
    expect(p2.update?.tracking).toBe("live");
    // With s=1.0 (very low minCutoff=0.15), a step is damped
    const rawTargetX = (0.52 - 0.12) / 0.76;
    expect(p2.update!.x).toBeGreaterThan(0.5);
    expect(p2.update!.x).toBeLessThan(rawTargetX);
  });

  it("holds still-hand cursor std-dev < 1.5 px on 1920px screen under sigma=0.002 noise at s=0.5", () => {
    const engine = createPointerEngine({ smoothing: 0.5 });
    // Deterministic Box-Muller noise sigma = 0.002
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const gauss = () => {
      const u1 = Math.max(1e-9, rand());
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * rand());
    };

    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < 150; i++) {
      const nx = 0.5 + gauss() * 0.002;
      const ny = 0.425 + gauss() * 0.002;
      const res = engine.process(makePointingHand(nx, ny), i * (1000 / 60));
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

  it("tracks a 1.5 screens/s sweep with < 100ms lag", () => {
    const engine = createPointerEngine({ smoothing: 0.5 });
    // Settle at screen x = 0.10 (cam x = 0.12 + 0.10 * 0.76 = 0.196)
    for (let i = 0; i < 10; i++) {
      engine.process(makePointingHand(0.196, 0.35), i * (1000 / 60));
    }

    // Sweep at 1.5 screens/s for 300ms (screen x: 0.10 -> 0.55)
    const startMs = 200;
    const lagsMs: number[] = [];
    for (let dt = 16.67; dt <= 300; dt += 16.67) {
      const screenTarget = 0.1 + (1.5 * dt) / 1000;
      const camX = 0.12 + screenTarget * 0.76;
      const res = engine.process(makePointingHand(camX, 0.35), startMs + dt);
      if (dt >= 100 && res.update) {
        // Equivalent time lag = (target - actual) / speed
        const lagMs = ((screenTarget - res.update.x) / 1.5) * 1000;
        lagsMs.push(lagMs);
      }
    }

    const maxLagMs = Math.max(...lagsMs);
    expect(maxLagMs).toBeLessThan(100);
  });

  it("applies deadband (< 0.0012 at speed < 0.25 screen/s) and disables it above 0.25 screen/s", () => {
    const engine = createPointerEngine({ smoothing: 0.0 }); // high minCutoff=1.2 for responsiveness
    const p0 = engine.process(makePointingHand(0.50, 0.425), 0);
    const x0 = p0.update!.x;

    // Tiny slow drift: 0.0005 camera (~0.0007 screen) over 100ms -> speed ~ 0.007 screen/s < 0.25
    const p1 = engine.process(makePointingHand(0.5005, 0.425), 100);
    expect(p1.update!.x).toBe(x0);

    // Fast move: 0.05 camera (~0.071 screen) over 100ms -> speed ~ 0.71 screen/s > 0.25
    const p2 = engine.process(makePointingHand(0.55, 0.425), 200);
    expect(p2.update!.x).toBeGreaterThan(x0 + 0.01);
  });

  it("applies pointer acceleration for fast motion and clamps to [0, 1] bounds", () => {
    // Slow move from screen x=0.2 to 0.3 over 1000ms (speed = 0.1 < 0.4 -> gain = 1.0)
    const slowEngine = createPointerEngine({ smoothing: 0.0 });
    const s0 = slowEngine.process(makePointingHand(0.12 + 0.2 * 0.76, 0.35), 0);
    let sLast = s0;
    for (let t = 20; t <= 1000; t += 20) {
      const frac = 0.2 + 0.1 * (t / 1000);
      sLast = slowEngine.process(makePointingHand(0.12 + frac * 0.76, 0.35), t);
    }
    const slowDelta = sLast.update!.x - s0.update!.x;

    // Fast move of same 0.1 screen distance over 50ms (speed = 2.0 -> gain = 1.6)
    const fastEngine = createPointerEngine({ smoothing: 0.0 });
    const f0 = fastEngine.process(makePointingHand(0.12 + 0.2 * 0.76, 0.35), 0);
    let fLast = f0;
    for (let t = 10; t <= 50; t += 10) {
      const frac = 0.2 + 0.1 * (t / 50);
      fLast = fastEngine.process(makePointingHand(0.12 + frac * 0.76, 0.35), t);
    }
    const fastDelta = fLast.update!.x - f0.update!.x;

    expect(fastDelta).toBeGreaterThan(slowDelta * 1.2);

    // Clamp to [0, 1] even under high acceleration near edge
    const edge = fastEngine.process(makePointingHand(0.88, 0.35), 70);
    expect(edge.update!.x).toBeLessThanOrEqual(1);
    expect(edge.update!.x).toBeGreaterThanOrEqual(0);
  });

  it("coasts up to 600ms with decaying velocity extrapolation (120ms, tau 60ms), holds buttons, and releases after 600ms", () => {
    const engine = createPointerEngine({ smoothing: 0.0 });
    // Build rightward velocity then start dragging
    engine.process(makePointingHand(0.30, 0.425), 0);
    engine.process(makePointingHand(0.35, 0.425, { pinchRatio: 0.20 }), 50);
    // Hold > 300ms to enter dragging
    engine.process(makePointingHand(0.35, 0.425, { pinchRatio: 0.20 }), 360);
    // Move right while dragging to establish velocity
    engine.process(makePointingHand(0.45, 0.425, { pinchRatio: 0.20 }), 400);
    const beforeLoss = engine.process(makePointingHand(0.55, 0.425, { pinchRatio: 0.20 }), 440);
    expect(beforeLoss.update?.phase).toBe("dragging");
    expect(beforeLoss.update?.tracking).toBe("live");
    const xAtLoss = beforeLoss.update!.x;

    // Coast at +50ms: active=true, tracking="coasting", extrapolated forward, button still held
    const coast50 = engine.process(null, 490);
    expect(coast50.update?.active).toBe(true);
    expect(coast50.update?.tracking).toBe("coasting");
    expect(coast50.update?.phase).toBe("dragging");
    expect(coast50.update!.x).toBeGreaterThan(xAtLoss);
    expect(coast50.commands.some((c) => c.type === "button" && c.action === "up")).toBe(false);

    // Coast at +150ms (past 120ms extrapolation cap) vs +400ms: position holds steady
    const coast150 = engine.process(null, 590);
    const coast400 = engine.process(null, 840);
    expect(coast150.update?.active).toBe(true);
    expect(coast150.update?.tracking).toBe("coasting");
    expect(coast400.update?.active).toBe(true);
    expect(coast400.update?.x).toBeCloseTo(coast150.update!.x, 5);
    expect(coast400.commands.some((c) => c.type === "button" && c.action === "up")).toBe(false);

    // Coast at +601ms: button up emitted, active=false
    const lost601 = engine.process(null, 1041);
    expect(lost601.update?.active).toBe(false);
    expect(lost601.update?.phase).toBe("hover");
    expect(lost601.commands).toContainEqual({ type: "button", button: "left", action: "up" });
  });

  it("reacquires within 600ms with no One-Euro reset and blends smoothly over 80ms without jumping", () => {
    const engine = createPointerEngine({ smoothing: 0.5 });
    engine.process(makePointingHand(0.40, 0.425), 0);
    const lastLive = engine.process(makePointingHand(0.40, 0.425), 33);
    const heldX = lastLive.update!.x;

    // Lost for 200ms
    const coast = engine.process(null, 233);
    expect(coast.update?.active).toBe(true);
    expect(coast.update?.tracking).toBe("coasting");

    // Reacquire at shifted position (0.60, 0.425) at t=250: first frame should NOT jump
    const req0 = engine.process(makePointingHand(0.60, 0.425), 250);
    expect(req0.update?.active).toBe(true);
    expect(req0.update?.tracking).toBe("live");
    expect(req0.update!.x).toBeCloseTo(heldX, 3);

    // Mid-blend at +40ms (t=290): partially blended toward target
    const req40 = engine.process(makePointingHand(0.60, 0.425), 290);
    expect(req40.update!.x).toBeGreaterThan(heldX + 0.01);

    // Post-blend at +90ms (t=340): fully converged past mid-blend
    const req90 = engine.process(makePointingHand(0.60, 0.425), 340);
    expect(req90.update!.x).toBeGreaterThan(req40.update!.x);
  });

  it("accepts confidence >= 0.35 and rejects < 0.35", () => {
    const engine = createPointerEngine();
    const rejected = engine.process(makePointingHand(0.50, 0.425), 0, { confidence: 0.34 });
    expect(rejected.update).toBeNull();

    const accepted = engine.process(makePointingHand(0.50, 0.425), 33, { confidence: 0.35 });
    expect(accepted.update?.active).toBe(true);
    expect(accepted.update?.tracking).toBe("live");
  });

  it("never releases mouse button on a single missed frame while dragging", () => {
    const engine = createPointerEngine();
    engine.process(makePointingHand(0.40, 0.425), 0);
    engine.process(makePointingHand(0.40, 0.425, { pinchRatio: 0.20 }), 33);
    engine.process(makePointingHand(0.40, 0.425, { pinchRatio: 0.20 }), 350);
    const drag = engine.process(makePointingHand(0.50, 0.425, { pinchRatio: 0.20 }), 383);
    expect(drag.update?.phase).toBe("dragging");

    // Single missed frame
    const missed = engine.process(null, 400);
    expect(missed.update?.active).toBe(true);
    expect(missed.update?.tracking).toBe("coasting");
    expect(missed.update?.phase).toBe("dragging");
    expect(missed.commands.some((c) => c.type === "button" && c.action === "up")).toBe(false);

    // Next frame recovers
    const recovered = engine.process(makePointingHand(0.52, 0.425, { pinchRatio: 0.20 }), 417);
    expect(recovered.update?.active).toBe(true);
    expect(recovered.update?.tracking).toBe("live");
    expect(recovered.update?.phase).toBe("dragging");
  });
});

describe("pointer engine v17 window actions", () => {
  function performClick(engine: ReturnType<typeof createPointerEngine>, startMs: number): number {
    engine.process(makePointingHand(0.50, 0.425), startMs);
    engine.process(makePointingHand(0.50, 0.425, { pinchRatio: 0.20 }), startMs + 33);
    const release = engine.process(makePointingHand(0.50, 0.425, { pinchRatio: 0.50 }), startMs + 100);
    expect(release.update?.phase).toBe("hover");
    expect(release.commands).toContainEqual({ type: "button", button: "left", action: "up" });
    return startMs + 100;
  }

  function stepPose(
    engine: ReturnType<typeof createPointerEngine>,
    makeLandmarks: () => Landmarks21,
    startMs: number,
    durationMs: number,
    stepMs = 33,
  ) {
    const results: ReturnType<typeof engine.process>[] = [];
    for (let t = startMs; t <= startMs + durationMs; t += stepMs) {
      results.push(engine.process(makeLandmarks(), t));
    }
    return results;
  }

  it("click then FIST 800ms emits close once and freezes cursor/mouse commands", () => {
    const engine = createPointerEngine();
    const clickEnd = performClick(engine, 0);

    // 3 frames (~66ms) to stabilize + 800ms hold -> run for 900ms
    const results = stepPose(engine, () => makeFist({ wristX: 0.5, wristY: 0.6 }), clickEnd + 33, 900);
    const windowCmds = results.flatMap((r) => r.commands).filter((c) => c.type === "window_action");
    expect(windowCmds).toEqual([{ type: "window_action", action: "close" }]);

    // Should have emitted progress while holding and null after completion
    const holdingUpdates = results.filter((r) => r.update?.windowAction != null);
    expect(holdingUpdates.length).toBeGreaterThan(5);
    expect(holdingUpdates[0].update?.windowAction?.kind).toBe("close");
    expect(results[results.length - 1].update?.windowAction).toBeNull();

    // No mouse move or button commands emitted during FIST hold
    const mouseCmds = results
      .flatMap((r) => r.commands)
      .filter((c) => c.type === "move" || c.type === "button");
    expect(mouseCmds).toEqual([]);
  });

  it("FIST 600ms then release emits nothing", () => {
    const engine = createPointerEngine();
    const clickEnd = performClick(engine, 0);

    const results = stepPose(engine, () => makeFist({ wristX: 0.5, wristY: 0.6 }), clickEnd + 33, 600);
    expect(results.some((r) => r.update?.windowAction?.kind === "close")).toBe(true);
    expect(results.flatMap((r) => r.commands).filter((c) => c.type === "window_action")).toEqual([]);

    // Release back to pointing hand
    const released = engine.process(makePointingHand(0.50, 0.425), clickEnd + 666);
    expect(released.update?.windowAction).toBeNull();
    expect(released.commands.filter((c) => c.type === "window_action")).toEqual([]);
  });

  it("click then OPEN_PALM 500ms emits maximize once and suppresses mouse commands while held", () => {
    const engine = createPointerEngine();
    const clickEnd = performClick(engine, 0);

    const results = stepPose(
      engine,
      () => makeOpenPalm({ wristX: 0.5, wristY: 0.6 }),
      clickEnd + 33,
      600,
    );
    const windowCmds = results.flatMap((r) => r.commands).filter((c) => c.type === "window_action");
    expect(windowCmds).toEqual([{ type: "window_action", action: "maximize" }]);

    // Once holding (from frame 3 onward), no move/button commands are emitted
    const firstHoldIdx = results.findIndex((r) => r.update?.windowAction != null);
    expect(firstHoldIdx).toBeGreaterThanOrEqual(2);
    const mouseCmdsDuringHold = results
      .slice(firstHoldIdx)
      .flatMap((r) => r.commands)
      .filter((c) => c.type === "move" || c.type === "button");
    expect(mouseCmdsDuringHold).toEqual([]);
  });

  it("click then two fingers (PEACE) 500ms emits minimize once and suppresses mouse commands while held", () => {
    const engine = createPointerEngine();
    const clickEnd = performClick(engine, 0);

    const results = stepPose(
      engine,
      () => makePeace({ wristX: 0.5, wristY: 0.6 }),
      clickEnd + 33,
      600,
    );
    const windowCmds = results.flatMap((r) => r.commands).filter((c) => c.type === "window_action");
    expect(windowCmds).toEqual([{ type: "window_action", action: "minimize" }]);

    const firstHoldIdx = results.findIndex((r) => r.update?.windowAction != null);
    expect(firstHoldIdx).toBeGreaterThanOrEqual(2);
    const mouseCmdsDuringHold = results
      .slice(firstHoldIdx)
      .flatMap((r) => r.commands)
      .filter((c) => c.type === "move" || c.type === "button");
    expect(mouseCmdsDuringHold).toEqual([]);
  });

  it("does not count pose-holds when not armed (no prior click)", () => {
    const engine = createPointerEngine();
    engine.process(makePointingHand(0.50, 0.425), 0);

    const palmRes = stepPose(engine, () => makeOpenPalm({ wristX: 0.5, wristY: 0.6 }), 33, 600);
    const peaceRes = stepPose(engine, () => makePeace({ wristX: 0.5, wristY: 0.6 }), 700, 600);
    const fistRes = stepPose(engine, () => makeFist({ wristX: 0.5, wristY: 0.6 }), 1400, 900);

    const all = [...palmRes, ...peaceRes, ...fistRes];
    expect(all.some((r) => r.update?.windowAction != null)).toBe(false);
    expect(all.flatMap((r) => r.commands).filter((c) => c.type === "window_action")).toEqual([]);
  });

  it("does not arm after a drag (>= 300ms pinch)", () => {
    const engine = createPointerEngine();
    engine.process(makePointingHand(0.50, 0.425), 0);
    engine.process(makePointingHand(0.50, 0.425, { pinchRatio: 0.20 }), 33);
    // Hold >= 300ms -> dragging
    const drag = engine.process(makePointingHand(0.55, 0.425, { pinchRatio: 0.20 }), 350);
    expect(drag.update?.phase).toBe("dragging");
    // Release drag
    engine.process(makePointingHand(0.55, 0.425, { pinchRatio: 0.50 }), 400);

    const palmRes = stepPose(engine, () => makeOpenPalm({ wristX: 0.55, wristY: 0.6 }), 433, 600);
    expect(palmRes.some((r) => r.update?.windowAction != null)).toBe(false);
    expect(palmRes.flatMap((r) => r.commands).filter((c) => c.type === "window_action")).toEqual([]);
  });

  it("disarms after 2.5s without starting a pose-hold", () => {
    const engine = createPointerEngine();
    const clickEnd = performClick(engine, 0);

    // Hover past 2500ms arming window
    engine.process(makePointingHand(0.50, 0.425), clickEnd + 2501);

    const palmRes = stepPose(
      engine,
      () => makeOpenPalm({ wristX: 0.5, wristY: 0.6 }),
      clickEnd + 2534,
      600,
    );
    expect(palmRes.some((r) => r.update?.windowAction != null)).toBe(false);
    expect(palmRes.flatMap((r) => r.commands).filter((c) => c.type === "window_action")).toEqual([]);
  });

  it("enforces 1.5s lockout after command and requires a new click to re-arm", () => {
    const engine = createPointerEngine();
    const clickEnd = performClick(engine, 0);

    const firstHold = stepPose(
      engine,
      () => makeOpenPalm({ wristX: 0.5, wristY: 0.6 }),
      clickEnd + 33,
      600,
    );
    const fireIdx = firstHold.findIndex((r) =>
      r.commands.some((c) => c.type === "window_action" && c.action === "maximize"),
    );
    expect(fireIdx).toBeGreaterThanOrEqual(0);
    const firedAtMs = firstHold[fireIdx].update!.timestamp;

    // Immediately holding PEACE without clicking -> disarmed, nothing happens
    const noClick = stepPose(
      engine,
      () => makePeace({ wristX: 0.5, wristY: 0.6 }),
      firedAtMs + 33,
      600,
    );
    expect(noClick.flatMap((r) => r.commands).filter((c) => c.type === "window_action")).toEqual([]);

    // Click during the 1500ms lockout -> cannot trigger during lockout
    const lockoutClickEnd = performClick(engine, firedAtMs + 700);
    const duringLockout = stepPose(
      engine,
      () => makePeace({ wristX: 0.5, wristY: 0.6 }),
      lockoutClickEnd + 33,
      600,
    );
    expect(
      duringLockout
        .filter((r) => r.update!.timestamp < firedAtMs + 1500)
        .flatMap((r) => r.commands)
        .filter((c) => c.type === "window_action"),
    ).toEqual([]);

    // After 1500ms lockout expires, a new click + PEACE 500ms fires minimize
    const afterLockoutClick = performClick(engine, firedAtMs + 1550);
    const afterLockout = stepPose(
      engine,
      () => makePeace({ wristX: 0.5, wristY: 0.6 }),
      afterLockoutClick + 33,
      600,
    );
    expect(
      afterLockout.flatMap((r) => r.commands).filter((c) => c.type === "window_action"),
    ).toEqual([{ type: "window_action", action: "minimize" }]);
  });

  it("cancels immediately on wrong pose switch without emitting a command", () => {
    const engine = createPointerEngine();
    const clickEnd = performClick(engine, 0);

    // Start holding OPEN_PALM for 250ms
    const palmRes = stepPose(
      engine,
      () => makeOpenPalm({ wristX: 0.5, wristY: 0.6 }),
      clickEnd + 33,
      250,
    );
    expect(palmRes[palmRes.length - 1].update?.windowAction?.kind).toBe("maximize");

    // Switch to FIST -> cancels immediately
    const switched = engine.process(makeFist({ wristX: 0.5, wristY: 0.6 }), clickEnd + 316);
    expect(switched.update?.windowAction).toBeNull();
    expect(switched.commands.filter((c) => c.type === "window_action")).toEqual([]);
  });

  it("tolerates <= 200ms hand loss while holding and cancels if hand is lost > 200ms", () => {
    const engine = createPointerEngine();
    const clickEnd = performClick(engine, 0);

    const palmRes = stepPose(
      engine,
      () => makeOpenPalm({ wristX: 0.5, wristY: 0.6 }),
      clickEnd + 33,
      200,
    );
    const lastHeldMs = palmRes[palmRes.length - 1].update!.timestamp;
    expect(palmRes[palmRes.length - 1].update?.windowAction?.kind).toBe("maximize");

    // Hand lost for 150ms (<= 200ms): still holding
    const briefLoss = engine.process(null, lastHeldMs + 150);
    expect(briefLoss.update?.windowAction?.kind).toBe("maximize");

    // Hand lost for 201ms (> 200ms): cancelled
    const longLoss = engine.process(null, lastHeldMs + 201);
    expect(longLoss.update?.windowAction).toBeNull();
    expect(longLoss.commands.filter((c) => c.type === "window_action")).toEqual([]);
  });

  it("new pinch cancels an active hold and re-arms on click release", () => {
    const engine = createPointerEngine();
    const clickEnd = performClick(engine, 0);

    const palmRes = stepPose(
      engine,
      () => makeOpenPalm({ wristX: 0.5, wristY: 0.6 }),
      clickEnd + 33,
      200,
    );
    const lastHeldMs = palmRes[palmRes.length - 1].update!.timestamp;
    expect(palmRes[palmRes.length - 1].update?.windowAction?.kind).toBe("maximize");

    // New pinch cancels maximize hold and enters pressed
    const pinchDown = engine.process(
      makePointingHand(0.50, 0.425, { pinchRatio: 0.20 }),
      lastHeldMs + 33,
    );
    expect(pinchDown.update?.phase).toBe("pressed");
    expect(pinchDown.update?.windowAction).toBeNull();
    expect(pinchDown.commands).toContainEqual({ type: "button", button: "left", action: "down" });

    // Release pinch (< 300ms) -> re-arms for PEACE -> minimize
    const pinchUp = engine.process(
      makePointingHand(0.50, 0.425, { pinchRatio: 0.50 }),
      lastHeldMs + 99,
    );
    expect(pinchUp.commands).toContainEqual({ type: "button", button: "left", action: "up" });

    const peaceRes = stepPose(
      engine,
      () => makePeace({ wristX: 0.5, wristY: 0.6 }),
      lastHeldMs + 132,
      600,
    );
    expect(peaceRes.flatMap((r) => r.commands).filter((c) => c.type === "window_action")).toEqual([
      { type: "window_action", action: "minimize" },
    ]);
  });
});
