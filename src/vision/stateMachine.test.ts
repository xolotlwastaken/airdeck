import { describe, expect, it } from "vitest";
import type { GestureEvent, Landmarks21 } from "../contracts/gestures";
import {
  createGestureEngine,
  createVolumeDispatchThrottle,
  STATE_MACHINE_THRESHOLDS,
} from "./stateMachine";
import {
  makeFist,
  makeOpenPalm,
  makePeace,
  makePinch,
  makeShush,
  translateLandmarks,
} from "./testHelpers";

function feedFrames(
  engine: ReturnType<typeof createGestureEngine>,
  landmarks: Landmarks21 | null,
  startMs: number,
  count: number,
  stepMs = 33,
): GestureEvent[] {
  const events: GestureEvent[] = [];
  for (let i = 0; i < count; i++) {
    const res = engine.process(landmarks, startMs + i * stepMs);
    events.push(...res.gestures);
  }
  return events;
}

describe("GestureStateMachine (createGestureEngine)", () => {
  it("matches all frozen numeric constants from STATE_MACHINE.md", () => {
    expect(STATE_MACHINE_THRESHOLDS.stableFramesRequired).toBe(3);
    expect(STATE_MACHINE_THRESHOLDS.dwellGraceMs).toBe(120);
    expect(STATE_MACHINE_THRESHOLDS.globalLockoutMs).toBe(250);
    expect(STATE_MACHINE_THRESHOLDS.minConfidence).toBe(0.6);
    expect(STATE_MACHINE_THRESHOLDS.typingZoneWristY).toBe(0.75);
    expect(STATE_MACHINE_THRESHOLDS.openPalmMaxSpeedHandWidthsPerSec).toBe(0.25);
    expect(STATE_MACHINE_THRESHOLDS.waveCancelSpeedHandWidthsPerSec).toBe(1.0);
    expect(STATE_MACHINE_THRESHOLDS.swipeMinSpeedScreensPerSec).toBe(1.6);
    expect(STATE_MACHINE_THRESHOLDS.swipeMinSustainedFrames).toBe(4);
    expect(STATE_MACHINE_THRESHOLDS.swipeMinDisplacement).toBe(0.25);
    expect(STATE_MACHINE_THRESHOLDS.swipeMaxVerticalDriftRatio).toBe(0.4);
    expect(STATE_MACHINE_THRESHOLDS.swipeReturnStrokeIgnoreMs).toBe(300);
    expect(STATE_MACHINE_THRESHOLDS.volumeGain).toBe(2.0);
    expect(STATE_MACHINE_THRESHOLDS.volumeDeadZone).toBe(0.02);
    expect(STATE_MACHINE_THRESHOLDS.scrollGain).toBe(4.0);
    expect(STATE_MACHINE_THRESHOLDS.scrollDeadZone).toBe(0.03);
    expect(STATE_MACHINE_THRESHOLDS.dwellMs).toEqual({
      OPEN_PALM: 350,
      SWIPE_LEFT: 0,
      SWIPE_RIGHT: 0,
      PINCH_VOLUME: 400,
      MIC_MUTE: 450,
      PEACE_SCROLL: 250,
    });
    expect(STATE_MACHINE_THRESHOLDS.cooldownMs).toEqual({
      OPEN_PALM: 1200,
      SWIPE_LEFT: 800,
      SWIPE_RIGHT: 800,
      PINCH_VOLUME: 300,
      MIC_MUTE: 1500,
      PEACE_SCROLL: 300,
    });
  });

  describe("stability, dwell, trigger, cooldown, and global lockout", () => {
    it("requires 3 consecutive stable frames before starting DWELLING", () => {
      const engine = createGestureEngine();
      const palm = makeOpenPalm();

      const r1 = engine.process(palm, 0);
      expect(r1.state).toBe("IDLE");
      expect(r1.gestures).toHaveLength(0);

      const r2 = engine.process(palm, 33);
      expect(r2.state).toBe("IDLE");
      expect(r2.gestures).toHaveLength(0);

      const r3 = engine.process(palm, 66);
      expect(r3.state).toBe("DWELLING");
      expect(r3.gestures).toHaveLength(1);
      expect(r3.gestures[0].type).toBe("OPEN_PALM");
      expect(r3.gestures[0].state).toBe("DWELLING");
      expect(r3.gestures[0].progress).toBe(0);
    });

    it("triggers OPEN_PALM after 350ms dwell with PLAY_PAUSE action and enters 1200ms cooldown + 250ms lockout", () => {
      const engine = createGestureEngine();
      const palm = makeOpenPalm();

      // Frames 0, 33, 66 -> DWELLING starts at t=66
      feedFrames(engine, palm, 0, 3, 33);

      // Mid-dwell at t = 66 + 175 = 241 -> progress ~ 0.5
      const mid = engine.process(palm, 241);
      expect(mid.state).toBe("DWELLING");
      expect(mid.gestures[0].progress).toBeCloseTo(0.5, 2);

      // Just before 350ms at t = 66 + 349 = 415 -> still DWELLING
      const before = engine.process(palm, 415);
      expect(before.state).toBe("DWELLING");

      // At 350ms (t = 416) -> TRIGGERED -> internal COOLDOWN
      const trig = engine.process(palm, 416);
      expect(trig.gestures).toHaveLength(1);
      expect(trig.gestures[0].type).toBe("OPEN_PALM");
      expect(trig.gestures[0].state).toBe("TRIGGERED");
      expect(trig.gestures[0].action).toBe("PLAY_PAUSE");
      expect(trig.state).toBe("COOLDOWN");

      // During 1200ms cooldown (416..1616): blocked
      const inCooldown = engine.process(palm, 1600);
      expect(inCooldown.state).toBe("COOLDOWN");
      expect(inCooldown.gestures).toHaveLength(0);

      // At 1616: cooldown ends -> IDLE, global lockout active until 1616 + 250 = 1866
      const cooldownEnd = engine.process(palm, 1616);
      expect(cooldownEnd.state).toBe("IDLE");
      expect(cooldownEnd.gestures).toHaveLength(1);
      expect(cooldownEnd.gestures[0].state).toBe("IDLE");

      // Within 250ms global lockout (t = 1700, 1733, 1766): cannot start dwelling
      const lockedEvents = feedFrames(engine, palm, 1700, 3, 33);
      expect(engine.getState()).toBe("IDLE");
      expect(lockedEvents).toHaveLength(0);

      // After global lockout (>= 1866): 3 frames start DWELLING again
      const afterLockout = feedFrames(engine, palm, 1866, 3, 33);
      expect(engine.getState()).toBe("DWELLING");
      expect(afterLockout[0].type).toBe("OPEN_PALM");
    });

    it("triggers MIC_MUTE via FIST after 450ms dwell and 1500ms cooldown", () => {
      const engine = createGestureEngine();
      const fist = makeFist();

      // Start dwell at t=66
      feedFrames(engine, fist, 0, 3, 33);
      expect(engine.getState()).toBe("DWELLING");

      // At 66 + 449 = 515 -> still DWELLING
      expect(engine.process(fist, 515).state).toBe("DWELLING");

      // At 66 + 450 = 516 -> TRIGGERED MIC_MUTE
      const trig = engine.process(fist, 516);
      expect(trig.gestures[0].type).toBe("MIC_MUTE");
      expect(trig.gestures[0].state).toBe("TRIGGERED");
      expect(trig.gestures[0].action).toBe("MIC_TOGGLE");

      // Cooldown lasts 1500ms (until 2016)
      expect(engine.process(fist, 2015).state).toBe("COOLDOWN");
      expect(engine.process(fist, 2016).state).toBe("IDLE");
    });

    it("triggers MIC_MUTE via SHUSH (index-to-lips) after 450ms dwell", () => {
      const engine = createGestureEngine();
      const shush = makeShush();

      feedFrames(engine, shush, 0, 3, 33);
      expect(engine.getState()).toBe("DWELLING");

      const trig = engine.process(shush, 66 + 450);
      expect(trig.gestures[0].type).toBe("MIC_MUTE");
      expect(trig.gestures[0].state).toBe("TRIGGERED");
      expect(trig.gestures[0].action).toBe("MIC_TOGGLE");
    });

    it("scales dwell time by Settings.dwellScale without scaling cooldown", () => {
      const engine = createGestureEngine({
        settings: { dwellScale: 2.0 },
      });
      const palm = makeOpenPalm();

      feedFrames(engine, palm, 0, 3, 33); // dwellStart = 66, effectiveDwell = 700
      expect(engine.process(palm, 66 + 350).state).toBe("DWELLING");
      expect(engine.process(palm, 66 + 699).state).toBe("DWELLING");

      const trig = engine.process(palm, 66 + 700);
      expect(trig.gestures[0].state).toBe("TRIGGERED");

      // Cooldown must still be 1200ms (not 2400ms)
      expect(engine.process(palm, 766 + 1199).state).toBe("COOLDOWN");
      expect(engine.process(palm, 766 + 1200).state).toBe("IDLE");
    });

    it("ignores gestures disabled in Settings.enabled", () => {
      const engine = createGestureEngine({
        settings: {
          enabled: {
            OPEN_PALM: false,
            SWIPE_LEFT: true,
            SWIPE_RIGHT: true,
            PINCH_VOLUME: true,
            MIC_MUTE: true,
            PEACE_SCROLL: true,
          },
        },
      });
      const palm = makeOpenPalm();
      const events = feedFrames(engine, palm, 0, 20, 33);
      expect(engine.getState()).toBe("IDLE");
      expect(events).toHaveLength(0);
    });
  });

  describe("dwell abort and 120ms grace", () => {
    it("survives pose loss <= 120ms and completes dwell", () => {
      const engine = createGestureEngine();
      const palm = makeOpenPalm();
      const fist = makeFist();

      feedFrames(engine, palm, 0, 3, 33); // dwellStart = 66
      // Lose pose at t=150 for 120ms (up to t=270)
      const lost1 = engine.process(fist, 150);
      expect(lost1.state).toBe("DWELLING");
      const lost2 = engine.process(fist, 270);
      expect(lost2.state).toBe("DWELLING");

      // Recover pose at t=280 -> still dwelling
      const rec = engine.process(palm, 280);
      expect(rec.state).toBe("DWELLING");

      // Completes at t = 66 + 350 = 416
      const trig = engine.process(palm, 416);
      expect(trig.gestures[0].state).toBe("TRIGGERED");
    });

    it("aborts DWELLING to IDLE with one IDLE event when pose lost > 120ms", () => {
      const engine = createGestureEngine();
      const palm = makeOpenPalm();
      const fist = makeFist();

      feedFrames(engine, palm, 0, 3, 33); // dwellStart = 66
      expect(engine.process(fist, 150).state).toBe("DWELLING");
      // 271 - 150 = 121ms > 120ms -> abort!
      const aborted = engine.process(fist, 271);
      expect(aborted.state).toBe("IDLE");
      expect(aborted.gestures).toHaveLength(1);
      expect(aborted.gestures[0].state).toBe("IDLE");

      // Subsequent frame while still idle emits no extra IDLE event
      const next = engine.process(null, 304);
      expect(next.state).toBe("IDLE");
      expect(next.gestures).toHaveLength(0);
    });

    it("does NOT trigger while pose is currently lost inside the 120ms grace window", () => {
      const engine = createGestureEngine();
      const palm = makeOpenPalm();
      const fist = makeFist();

      feedFrames(engine, palm, 0, 3, 33); // dwellStart = 66, effectiveDwell = 350 -> due at 416
      // Drop pose at t=390 (still within 120ms grace at t=420)
      expect(engine.process(fist, 390).state).toBe("DWELLING");
      const atDueWhileLost = engine.process(fist, 420);
      expect(atDueWhileLost.state).toBe("DWELLING");
      expect(atDueWhileLost.gestures).toHaveLength(0);

      // Recover pose at t=450 (60ms <= 120ms grace) -> triggers now
      const recovered = engine.process(palm, 450);
      expect(recovered.gestures[0].state).toBe("TRIGGERED");
    });

    it("aborts DWELLING immediately with one IDLE event when hand leaves frame", () => {
      const engine = createGestureEngine();
      const palm = makeOpenPalm();

      feedFrames(engine, palm, 0, 3, 33);
      const res = engine.process(null, 100);
      expect(res.state).toBe("IDLE");
      expect(res.gestures).toHaveLength(1);
      expect(res.gestures[0].state).toBe("IDLE");
    });
  });

  describe("anti-false-trigger rules", () => {
    it("ignores frames with confidence < 0.6", () => {
      const engine = createGestureEngine();
      const palm = makeOpenPalm();
      const r = engine.process(palm, 0, { confidence: 0.59 });
      expect(r.detectedPose).toBeNull();
      expect(r.state).toBe("IDLE");
    });

    it("blocks gesture start in typing zone (wrist.y > 0.75)", () => {
      const engine = createGestureEngine();
      const lowPalm = makeOpenPalm({ wristY: 0.76 });
      const events = feedFrames(engine, lowPalm, 0, 15, 33);
      expect(engine.getState()).toBe("IDLE");
      expect(events).toHaveLength(0);
    });

    it("blocks static OPEN_PALM start when hand speed >= 0.25 hand-widths/s", () => {
      const engine = createGestureEngine();
      // handSize = 0.20; 0.25 hand-widths/s = 0.05 screens/s = 0.0025 per 50ms -> use 0.005 per 50ms (0.5 hw/s)
      const base = makeOpenPalm();
      for (let i = 0; i < 6; i++) {
        const res = engine.process(translateLandmarks(base, i * 0.005, 0), i * 50);
        expect(res.state).toBe("IDLE");
      }
    });

    it("cancels active static DWELLING when hand speed > 1.0 hand-widths/s (waving)", () => {
      const engine = createGestureEngine();
      const fist = makeFist({ wristX: 0.5, wristY: 0.65 }); // handSize = 0.20
      feedFrames(engine, fist, 0, 3, 33); // DWELLING at t=66
      expect(engine.getState()).toBe("DWELLING");

      // Move 0.015 in 33ms => 0.454 screens/s / 0.20 handSize = 2.27 hand-widths/s > 1.0!
      const waved = engine.process(translateLandmarks(fist, 0.015, 0), 99);
      expect(waved.state).toBe("IDLE");
      expect(waved.gestures).toHaveLength(1);
      expect(waved.gestures[0].state).toBe("IDLE");
    });
  });

  describe("swipe detection (SWIPE_LEFT / SWIPE_RIGHT)", () => {
    it("triggers SWIPE_RIGHT on OPEN_PALM with |v| > 1.6 screens/s over >= 4 frames and disp > 0.25", () => {
      const engine = createGestureEngine();
      const base = makeOpenPalm({ wristX: 0.2, wristY: 0.55 });

      // 5 frames (4 intervals) moving +0.08 per 33ms -> v = 2.42 screens/s, net disp = 0.32 > 0.25
      let triggered: GestureEvent | undefined;
      for (let i = 0; i < 5; i++) {
        const res = engine.process(translateLandmarks(base, i * 0.08, 0), i * 33);
        const trig = res.gestures.find((g) => g.state === "TRIGGERED");
        if (trig) triggered = trig;
      }

      expect(triggered).toBeDefined();
      expect(triggered!.type).toBe("SWIPE_RIGHT");
      expect(triggered!.action).toBe("NEXT_SLIDE");
      expect(engine.getState()).toBe("COOLDOWN");

      // 800ms cooldown from t=132 -> ends at 932
      expect(engine.process(base, 931).state).toBe("COOLDOWN");
      expect(engine.process(base, 932).state).toBe("IDLE");
    });

    it("triggers SWIPE_LEFT on PEACE pose", () => {
      const engine = createGestureEngine();
      const base = makePeace({ wristX: 0.8, wristY: 0.55 });

      let triggered: GestureEvent | undefined;
      for (let i = 0; i < 5; i++) {
        const res = engine.process(translateLandmarks(base, -i * 0.08, 0), i * 33);
        const trig = res.gestures.find((g) => g.state === "TRIGGERED");
        if (trig) triggered = trig;
      }

      expect(triggered).toBeDefined();
      expect(triggered!.type).toBe("SWIPE_LEFT");
      expect(triggered!.action).toBe("PREV_SLIDE");
    });

    it("rejects swipe when vertical drift >= 40% of horizontal displacement", () => {
      const engine = createGestureEngine();
      const base = makeOpenPalm({ wristX: 0.2, wristY: 0.55 });

      // dx = 0.08/frame, dy = -0.036/frame => |dy|/|dx| = 0.45 >= 0.40
      const events: GestureEvent[] = [];
      for (let i = 0; i < 5; i++) {
        const res = engine.process(
          translateLandmarks(base, i * 0.08, -i * 0.036),
          i * 33,
        );
        events.push(...res.gestures);
      }

      expect(events.some((e) => e.state === "TRIGGERED")).toBe(false);
    });

    it("rejects swipe when sustained frames < 4 even if displacement > 0.25", () => {
      const engine = createGestureEngine();
      const base = makeOpenPalm({ wristX: 0.2, wristY: 0.55 });

      // Only 3 velocity intervals (4 frames total): dx = 0.12 -> disp = 0.36, v = 3.6
      const events: GestureEvent[] = [];
      for (let i = 0; i < 4; i++) {
        const res = engine.process(translateLandmarks(base, i * 0.12, 0), i * 33);
        events.push(...res.gestures);
      }
      expect(events.some((e) => e.state === "TRIGGERED")).toBe(false);
    });

    it("rejects swipe when pose is FIST", () => {
      const engine = createGestureEngine();
      const base = makeFist({ wristX: 0.2, wristY: 0.55 });
      const events: GestureEvent[] = [];
      for (let i = 0; i < 6; i++) {
        const res = engine.process(translateLandmarks(base, i * 0.08, 0), i * 33);
        events.push(...res.gestures);
      }
      expect(events.some((e) => e.state === "TRIGGERED")).toBe(false);
    });

    it("ignores opposite-direction return stroke within 300ms of swipe", () => {
      const engine = createGestureEngine();
      const base = makeOpenPalm({ wristX: 0.2, wristY: 0.55 });

      // Trigger SWIPE_RIGHT at t=132
      for (let i = 0; i < 5; i++) {
        engine.process(translateLandmarks(base, i * 0.08, 0), i * 33);
      }
      expect(engine.getState()).toBe("COOLDOWN");

      // Immediately swing back left during t=165..330 -> must be ignored
      const backEvents: GestureEvent[] = [];
      for (let i = 1; i <= 5; i++) {
        const res = engine.process(
          translateLandmarks(base, 0.32 - i * 0.08, 0),
          132 + i * 33,
        );
        backEvents.push(...res.gestures);
      }
      expect(backEvents.some((e) => e.type === "SWIPE_LEFT")).toBe(false);
    });
  });

  describe("continuous channels (PINCH_VOLUME and PEACE_SCROLL)", () => {
    it("PINCH_VOLUME locks y0/v0 after 400ms dwell, applies dead zone 0.02 and gain 2.0, exits on > 0.40 with 300ms cooldown", () => {
      const engine = createGestureEngine({ initialVolume: 0.5 });
      const pinchStart = makePinch({ wristY: 0.65, midpointY: 0.5, pinchRatio: 0.2 });

      // 3 stable frames -> dwellStart = 66
      feedFrames(engine, pinchStart, 0, 3, 33);
      expect(engine.getState()).toBe("DWELLING");

      // Lock in at t = 66 + 400 = 466
      const lock = engine.process(pinchStart, 466);
      expect(lock.state).toBe("CONTINUOUS_ACTIVE");
      expect(lock.gestures[0].type).toBe("PINCH_VOLUME");
      expect(lock.gestures[0].state).toBe("CONTINUOUS_ACTIVE");
      expect(lock.continuous).toEqual([
        { channel: "volume", value: 0.5, active: true, timestamp: 466 },
      ]);

      // Within dead zone (|y0 - y| = 0.015 < 0.02) -> value remains v0 (0.5)
      const inDeadZone = engine.process(
        makePinch({ wristY: 0.65, midpointY: 0.485, pinchRatio: 0.25 }),
        500,
      );
      expect(inDeadZone.continuous[0].value).toBeCloseTo(0.5, 5);

      // Move up by 0.15 (y = 0.35): value = clamp(0.5 + 0.15 * 2.0, 0, 1) = 0.80
      // Also test hysteresis: pinchRatio = 0.35 (between 0.28 and 0.40) stays active!
      const moveUp = engine.process(
        makePinch({ wristY: 0.65, midpointY: 0.35, pinchRatio: 0.35 }),
        533,
      );
      expect(moveUp.state).toBe("CONTINUOUS_ACTIVE");
      expect(moveUp.continuous[0].value).toBeCloseTo(0.8, 5);
      expect(moveUp.continuous[0].active).toBe(true);

      // Clamp upper bound at 1.0 (y = 0.10 -> 0.5 + 0.4 * 2 = 1.3 -> 1.0)
      const clampHigh = engine.process(
        makePinch({ wristY: 0.65, midpointY: 0.1, pinchRatio: 0.2 }),
        566,
      );
      expect(clampHigh.continuous[0].value).toBe(1);

      // Release pinch (pinchRatio = 0.42 > 0.40) -> exit to COOLDOWN(300)
      const release = engine.process(
        makePinch({ wristY: 0.65, midpointY: 0.35, pinchRatio: 0.42 }),
        600,
      );
      expect(release.state).toBe("COOLDOWN");
      expect(release.continuous).toEqual([
        { channel: "volume", value: 1, active: false, timestamp: 600 },
      ]);

      // Cooldown 300ms: still COOLDOWN at 899, IDLE at 900
      expect(engine.process(null, 899).state).toBe("COOLDOWN");
      expect(engine.process(null, 900).state).toBe("IDLE");
    });

    it("continues active PINCH_VOLUME smoothly even if hand lowers below typing zone y=0.75", () => {
      const engine = createGestureEngine({ initialVolume: 0.6 });
      const pinchStart = makePinch({ wristY: 0.65, midpointY: 0.5, pinchRatio: 0.2 });
      feedFrames(engine, pinchStart, 0, 3, 33);
      engine.process(pinchStart, 466); // lock in
      expect(engine.getState()).toBe("CONTINUOUS_ACTIVE");

      // Lower hand so wrist.y = 0.80 (> 0.75) and midpointY = 0.70 -> v = 0.6 + (0.5 - 0.7)*2 = 0.2
      const lowered = engine.process(
        makePinch({ wristY: 0.8, midpointY: 0.7, pinchRatio: 0.2 }),
        500,
      );
      expect(lowered.state).toBe("CONTINUOUS_ACTIVE");
      expect(lowered.continuous[0].value).toBeCloseTo(0.2, 5);
    });

    it("supports dynamic profile bindings via setBindings and optional built-in One-Euro filter", () => {
      const engine = createGestureEngine({ useFilter: true });
      engine.setBindings({
        SWIPE_RIGHT: "SKIP_FORWARD_10",
        OPEN_PALM: "PLAY_PAUSE",
      });

      const palm = makeOpenPalm({ wristX: 0.4, wristY: 0.5 });
      feedFrames(engine, palm, 0, 3, 33);
      const trig = engine.process(palm, 66 + 350);
      expect(trig.gestures[0].action).toBe("PLAY_PAUSE");
      expect(trig.landmarks).toHaveLength(21);
    });

    it("PEACE_SCROLL locks after 250ms dwell, applies dead zone 0.03 and gain 4.0, exits with 300ms cooldown", () => {
      const engine = createGestureEngine();
      const peace0 = makePeace({ wristY: 0.65 }); // anchor (lm[9]) y = 0.45

      // 3 stable frames -> dwellStart = 66
      feedFrames(engine, peace0, 0, 3, 33);
      expect(engine.getState()).toBe("DWELLING");

      // Lock in at t = 66 + 250 = 316
      const lock = engine.process(peace0, 316);
      expect(lock.state).toBe("CONTINUOUS_ACTIVE");
      expect(lock.continuous).toEqual([
        { channel: "scroll", value: 0, active: true, timestamp: 316 },
      ]);

      // Dead zone: dy = 0.025 < 0.03 -> 0
      const dead = engine.process(translateLandmarks(peace0, 0, -0.025), 350);
      expect(dead.continuous[0].value).toBe(0);

      // Move up by 0.10 -> dy = +0.10 -> value = clamp(0.10 * 4, -1, 1) = +0.4
      const up = engine.process(translateLandmarks(peace0, 0, -0.10), 383);
      expect(up.continuous[0].value).toBeCloseTo(0.4, 5);

      // Move down by 0.30 -> dy = -0.30 -> value = clamp(-1.2, -1, 1) = -1.0
      const down = engine.process(translateLandmarks(peace0, 0, 0.30), 416);
      expect(down.continuous[0].value).toBe(-1);

      // Drop peace pose -> exits to COOLDOWN(300)
      const exit = engine.process(makeFist(), 450);
      expect(exit.state).toBe("COOLDOWN");
      expect(exit.continuous).toEqual([
        { channel: "scroll", value: 0, active: false, timestamp: 450 },
      ]);

      expect(engine.process(null, 749).state).toBe("COOLDOWN");
      expect(engine.process(null, 750).state).toBe("IDLE");
    });
  });

  describe("createVolumeDispatchThrottle (20Hz, delta >= 0.01)", () => {
    it("throttles set_volume dispatch to 20Hz (50ms) and delta >= 0.01", () => {
      const throttle = createVolumeDispatchThrottle();

      // First active update dispatches
      expect(throttle.shouldDispatch(0.5, 1000)).toBe(true);
      // Within 50ms -> rejected even with large delta
      expect(throttle.shouldDispatch(0.8, 1049)).toBe(false);
      // At >= 50ms but delta < 0.01 -> rejected
      expect(throttle.shouldDispatch(0.505, 1050)).toBe(false);
      // At >= 50ms and delta >= 0.01 -> dispatched
      expect(throttle.shouldDispatch(0.52, 1050)).toBe(true);
    });
  });
});
