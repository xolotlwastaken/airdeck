import { describe, expect, it } from "vitest";
import type { GestureEvent } from "../../src/contracts/gestures";
import { createGestureEngine } from "../../src/vision";
import {
  createFistFrame,
  createOpenPalmFrame,
  createShushFrame,
  generateHoldSequence,
  type SyntheticFrame,
} from "../helpers/synthetic";

function feed(engine: ReturnType<typeof createGestureEngine>, frames: SyntheticFrame[]): GestureEvent[] {
  const events: GestureEvent[] = [];
  for (const f of frames) {
    events.push(...engine.process(f.landmarks, f.nowMs).gestures);
  }
  return events;
}

describe("Dwell, abort, cooldown, and dwellScale (STATE_MACHINE.md)", () => {
  it("aborts OPEN_PALM when held < 350ms without firing TRIGGERED", () => {
    const engine = createGestureEngine();
    // 3 stable frames (0, 34, 68) -> dwell starts at 68ms.
    // Hold until 340ms (elapsed dwell = 272ms < 350ms), then drop hand for > 120ms grace.
    const holdFrames = generateHoldSequence(() => createOpenPalmFrame(), {
      startMs: 0,
      durationMs: 340,
      stepMs: 34,
    });
    const holdEvents = feed(engine, holdFrames);
    expect(holdEvents.some((e) => e.state === "DWELLING")).toBe(true);
    expect(holdEvents.some((e) => e.state === "TRIGGERED")).toBe(false);

    // Hand leaves frame -> must abort cleanly to IDLE
    const lastT = holdFrames[holdFrames.length - 1].nowMs;
    const dropEvents = feed(engine, [
      { landmarks: null, nowMs: lastT + 34 },
      { landmarks: null, nowMs: lastT + 170 },
    ]);
    expect(dropEvents.some((e) => e.state === "TRIGGERED")).toBe(false);
    expect(dropEvents.some((e) => e.state === "IDLE")).toBe(true);
    expect(engine.getState()).toBe("IDLE");
  });

  it("aborts MIC_MUTE (fist) when held < 450ms without firing", () => {
    const engine = createGestureEngine();
    // Dwell starts at 68ms; holding through 442ms gives 374ms < 450ms
    const holdFrames = generateHoldSequence(() => createFistFrame(), {
      startMs: 0,
      durationMs: 440,
      stepMs: 34,
    });
    const events = feed(engine, holdFrames);
    expect(events.some((e) => e.state === "DWELLING" && e.type === "MIC_MUTE")).toBe(true);
    expect(events.some((e) => e.state === "TRIGGERED")).toBe(false);

    // Drop hand -> aborts to IDLE
    const lastT = holdFrames[holdFrames.length - 1].nowMs;
    const abortRes = engine.process(null, lastT + 34);
    expect(abortRes.gestures.some((e) => e.state === "TRIGGERED")).toBe(false);
    expect(engine.getState()).toBe("IDLE");
  });

  it("triggers OPEN_PALM after 350ms dwell and strictly blocks double fire for 1200ms cooldown", () => {
    const engine = createGestureEngine();

    // Hold open palm for 1800ms straight
    const frames = generateHoldSequence(() => createOpenPalmFrame(), {
      startMs: 0,
      durationMs: 1800,
      stepMs: 34,
    });
    const events = feed(engine, frames);
    const triggers = events.filter((e) => e.state === "TRIGGERED" && e.type === "OPEN_PALM");

    // First trigger around t = 68 (3 stable frames) + 350 = ~418ms (442ms on 34ms grid).
    // Cooldown ends at ~442 + 1200 = 1642ms; global lockout ends at 1642 + 250 = 1892ms.
    // Therefore during 0..1800ms it MUST fire strictly ONCE.
    expect(triggers).toHaveLength(1);
    expect(triggers[0].action).toBe("PLAY_PAUSE");
    const firstFireMs = triggers[0].timestamp;
    expect(firstFireMs).toBeGreaterThanOrEqual(350);

    // Even if hand leaves and re-enters mid-cooldown (e.g. firstFireMs + 600ms),
    // it must NOT re-trigger before firstFireMs + 1200ms.
    const engine2 = createGestureEngine();
    const firstHold = generateHoldSequence(() => createOpenPalmFrame(), {
      startMs: 0,
      durationMs: 500,
      stepMs: 34,
    });
    const firstEvents = feed(engine2, firstHold);
    const t1 = firstEvents.find((e) => e.state === "TRIGGERED")!.timestamp;

    // Brief null gap then re-present palm well inside 1200ms cooldown
    const midCooldownFrames: SyntheticFrame[] = [
      { landmarks: null, nowMs: t1 + 100 },
      ...generateHoldSequence(() => createOpenPalmFrame(), {
        startMs: t1 + 200,
        durationMs: 900, // reaches t1 + 1100 < t1 + 1200
        stepMs: 34,
      }),
    ];
    const midEvents = feed(engine2, midCooldownFrames);
    expect(midEvents.filter((e) => e.state === "TRIGGERED")).toHaveLength(0);

    // Now after cooldown (1200ms) + global lockout (250ms) = t1 + 1450ms, holding again SHOULD fire
    const afterCooldownFrames = generateHoldSequence(() => createOpenPalmFrame(), {
      startMs: t1 + 1500,
      durationMs: 600,
      stepMs: 34,
    });
    const afterEvents = feed(engine2, afterCooldownFrames);
    const secondTriggers = afterEvents.filter(
      (e) => e.state === "TRIGGERED" && e.type === "OPEN_PALM"
    );
    expect(secondTriggers).toHaveLength(1);
    expect(secondTriggers[0].timestamp - t1).toBeGreaterThanOrEqual(1200);
  });

  it("triggers MIC_MUTE via FIST and strictly blocks double fire for 1500ms cooldown", () => {
    const engine = createGestureEngine();
    const firstHold = generateHoldSequence(() => createFistFrame(), {
      startMs: 0,
      durationMs: 600,
      stepMs: 34,
    });
    const firstEvents = feed(engine, firstHold);
    const firstTriggers = firstEvents.filter((e) => e.state === "TRIGGERED" && e.type === "MIC_MUTE");
    expect(firstTriggers).toHaveLength(1);
    expect(firstTriggers[0].action).toBe("MIC_TOGGLE");
    const t1 = firstTriggers[0].timestamp;

    // Attempt to fire again inside the 1500ms cooldown (up to t1 + 1400ms)
    const duringCooldown = [
      { landmarks: null, nowMs: t1 + 100 },
      ...generateHoldSequence(() => createFistFrame(), {
        startMs: t1 + 200,
        durationMs: 1200, // ends at t1 + 1400 < t1 + 1500
        stepMs: 34,
      }),
    ];
    const midEvents = feed(engine, duringCooldown);
    expect(midEvents.filter((e) => e.state === "TRIGGERED")).toHaveLength(0);

    // After 1500ms cooldown + 250ms lockout -> can trigger again
    const afterCooldown = generateHoldSequence(() => createFistFrame(), {
      startMs: t1 + 1800,
      durationMs: 700,
      stepMs: 34,
    });
    const afterEvents = feed(engine, afterCooldown);
    const secondTriggers = afterEvents.filter((e) => e.state === "TRIGGERED" && e.type === "MIC_MUTE");
    expect(secondTriggers).toHaveLength(1);
    expect(secondTriggers[0].timestamp - t1).toBeGreaterThanOrEqual(1500);
  });

  it("triggers MIC_MUTE via SHUSH near the mouth zone and obeys 1500ms cooldown", () => {
    const engine = createGestureEngine();
    const frames = generateHoldSequence(() => createShushFrame({ tipX: 0.5, tipY: 0.24 }), {
      startMs: 0,
      durationMs: 2100,
      stepMs: 34,
    });
    const events = feed(engine, frames);
    const triggers = events.filter((e) => e.state === "TRIGGERED" && e.type === "MIC_MUTE");

    // 1st trigger around ~544ms; 1500ms cooldown ends ~2044ms (+250ms lockout = 2294ms) -> only 1 fire in 2100ms
    expect(triggers).toHaveLength(1);
    expect(triggers[0].action).toBe("MIC_TOGGLE");
  });

  it("scales dwell time by settings.dwellScale (0.5x and 2.0x) without scaling cooldowns", () => {
    // 0.5x dwellScale: OPEN_PALM dwell = 175ms (vs 350ms default)
    const fastEngine = createGestureEngine({ settings: { dwellScale: 0.5 } });
    const fastFrames = generateHoldSequence(() => createOpenPalmFrame(), {
      startMs: 0,
      durationMs: 320,
      stepMs: 34,
    });
    const fastTriggers = feed(fastEngine, fastFrames).filter((e) => e.state === "TRIGGERED");
    expect(fastTriggers).toHaveLength(1);
    const fastFireMs = fastTriggers[0].timestamp;
    // 68ms (3 stable frames) + 175ms = 243ms -> fires before 320ms
    expect(fastFireMs).toBeLessThan(320);

    // Cooldown must NOT be scaled by 0.5x: still 1200ms!
    // Try firing again at fastFireMs + 700ms (which would pass if cooldown had been halved to 600ms)
    const cooldownProbe = [
      { landmarks: null, nowMs: fastFireMs + 100 },
      ...generateHoldSequence(() => createOpenPalmFrame(), {
        startMs: fastFireMs + 650,
        durationMs: 450, // reaches fastFireMs + 1100 < fastFireMs + 1200
        stepMs: 34,
      }),
    ];
    const probeEvents = feed(fastEngine, cooldownProbe);
    expect(probeEvents.filter((e) => e.state === "TRIGGERED")).toHaveLength(0);

    // 2.0x dwellScale: OPEN_PALM dwell = 700ms
    const slowEngine = createGestureEngine({ settings: { dwellScale: 2.0 } });
    const shortForSlow = generateHoldSequence(() => createOpenPalmFrame(), {
      startMs: 0,
      durationMs: 650, // 68 + 700 = 768ms needed -> must NOT trigger by 650ms
      stepMs: 34,
    });
    expect(feed(slowEngine, shortForSlow).filter((e) => e.state === "TRIGGERED")).toHaveLength(0);

    // Continue holding past 768ms -> MUST trigger
    const continueSlow = generateHoldSequence(() => createOpenPalmFrame(), {
      startMs: shortForSlow[shortForSlow.length - 1].nowMs + 34,
      durationMs: 300,
      stepMs: 34,
    });
    const slowTriggers = feed(slowEngine, continueSlow).filter((e) => e.state === "TRIGGERED");
    expect(slowTriggers).toHaveLength(1);
    expect(slowTriggers[0].timestamp).toBeGreaterThanOrEqual(700);
  });

  it("tolerates brief pose flicker <= 120ms during dwell but aborts on loss > 120ms", () => {
    const engine = createGestureEngine();
    // 3 stable frames (0, 34, 68) -> DWELLING starts at 68ms
    feed(engine, [
      { landmarks: createOpenPalmFrame(), nowMs: 0 },
      { landmarks: createOpenPalmFrame(), nowMs: 34 },
      { landmarks: createOpenPalmFrame(), nowMs: 68 },
      { landmarks: createOpenPalmFrame(), nowMs: 102 },
    ]);
    expect(engine.getState()).toBe("DWELLING");

    // 2 frames of different pose (fist) lasting 68ms (<= 120ms grace)
    feed(engine, [
      { landmarks: createFistFrame(), nowMs: 136 },
      { landmarks: createFistFrame(), nowMs: 170 },
    ]);
    expect(engine.getState()).toBe("DWELLING");

    // Recover open palm -> completes dwell and fires TRIGGERED
    const finishEvents = feed(
      engine,
      generateHoldSequence(() => createOpenPalmFrame(), {
        startMs: 204,
        durationMs: 300,
        stepMs: 34,
      })
    );
    expect(finishEvents.some((e) => e.state === "TRIGGERED" && e.type === "OPEN_PALM")).toBe(true);

    // Now test > 120ms pose loss -> must abort cleanly to IDLE
    const engine2 = createGestureEngine();
    feed(engine2, [
      { landmarks: createOpenPalmFrame(), nowMs: 0 },
      { landmarks: createOpenPalmFrame(), nowMs: 34 },
      { landmarks: createOpenPalmFrame(), nowMs: 68 },
      { landmarks: createOpenPalmFrame(), nowMs: 102 },
    ]);
    expect(engine2.getState()).toBe("DWELLING");

    const lossEvents = feed(engine2, [
      { landmarks: createFistFrame(), nowMs: 136 },
      { landmarks: createFistFrame(), nowMs: 204 },
      { landmarks: createFistFrame(), nowMs: 272 }, // 136ms > 120ms grace
    ]);
    expect(lossEvents.some((e) => e.state === "IDLE")).toBe(true);
    expect(lossEvents.some((e) => e.state === "TRIGGERED")).toBe(false);
    expect(engine2.getState()).toBe("IDLE");
  });

  it("enforces 250ms global lockout after cooldown ends before another gesture can start", () => {
    const engine = createGestureEngine();
    const palmEvents = feed(
      engine,
      generateHoldSequence(() => createOpenPalmFrame(), {
        startMs: 0,
        durationMs: 500,
        stepMs: 34,
      })
    );
    const tFire = palmEvents.find((e) => e.state === "TRIGGERED")!.timestamp;
    const cdEnd = tFire + 1200;

    // Immediately after cooldown ends (inside 250ms global lockout: cdEnd .. cdEnd + 200ms),
    // presenting a FIST must NOT enter DWELLING
    const duringLockout = feed(
      engine,
      generateHoldSequence(() => createFistFrame(), {
        startMs: cdEnd + 10,
        durationMs: 180,
        stepMs: 34,
      })
    );
    expect(duringLockout.some((e) => e.state === "DWELLING" || e.state === "TRIGGERED")).toBe(false);
    expect(engine.getState()).toBe("IDLE");

    // After global lockout (cdEnd + 260ms), FIST can dwell and trigger
    const afterLockout = feed(
      engine,
      generateHoldSequence(() => createFistFrame(), {
        startMs: cdEnd + 260,
        durationMs: 600,
        stepMs: 34,
      })
    );
    expect(afterLockout.some((e) => e.state === "TRIGGERED" && e.type === "MIC_MUTE")).toBe(true);
  });
});
