import { describe, expect, it } from "vitest";
import {
  HAND_CONNECTIONS,
  LANDMARKS_EVENT,
  MODE_BADGE_FADE_MS,
  POINTER_COASTING_ALPHA,
  POINTER_FADE_IN_MS,
  POINTER_FADE_OUT_MS,
  POINTER_RADIUS_MAX,
  POINTER_RADIUS_MIN,
  POINTER_WINDOW_ACTION_FLASH_MS,
  TRIGGER_FADE_MS,
  computeHudRenderFrame,
  createInitialHudState,
  reduceContinuousEvent,
  reduceGestureEvent,
  reduceHudAppModeEvent,
  reduceLandmarksEvent,
  reduceModeEvent,
  reducePointerEvent,
  reduceSettingsEvent,
  reduceTrackingEvent,
  resolveActionLabel,
} from "./hudState";
import type {
  ContinuousChannelUpdate,
  GestureEvent,
  Landmarks21,
  PointerUpdate,
  Settings,
} from "../contracts/gestures";

function makeSampleLandmarks(): Landmarks21 {
  return Array.from({ length: 21 }, (_, idx) => ({
    x: 0.2 + (idx % 5) * 0.1,
    y: 0.2 + Math.floor(idx / 5) * 0.12,
    z: 0,
  }));
}

describe("hudState", () => {
  it("exports frozen timing and landmarks event constants", () => {
    expect(TRIGGER_FADE_MS).toBe(800);
    expect(LANDMARKS_EVENT).toBe("airdeck://landmarks");
    expect(HAND_CONNECTIONS.length).toBe(21);
  });

  it("renders nothing at IDLE when debugHud is disabled", () => {
    const state = createInitialHudState(false);
    const frame = computeHudRenderFrame(state, 1000);
    expect(frame.isIdleClean).toBe(true);
    expect(frame.visual.visible).toBe(false);
    expect(frame.shouldRenderSkeleton).toBe(false);
  });

  it("maps DWELLING gesture event to visible HudVisualState with clamped progress", () => {
    const initial = createInitialHudState(false);
    const event: GestureEvent = {
      type: "OPEN_PALM",
      state: "DWELLING",
      progress: 0.65,
      anchor: { x: 0.42, y: 0.51, z: 0 },
      timestamp: 1000,
    };

    const next = reduceGestureEvent(initial, event, 1000);
    const frame = computeHudRenderFrame(next, 1016);

    expect(frame.isIdleClean).toBe(false);
    expect(frame.visual.visible).toBe(true);
    expect(frame.visual.state).toBe("DWELLING");
    expect(frame.visual.gesture).toBe("OPEN_PALM");
    expect(frame.visual.progress).toBeCloseTo(0.65, 4);
    expect(frame.visual.anchor).toEqual({ x: 0.42, y: 0.51, z: 0 });
  });

  it("preserves TRIGGERED pulse and label across immediate COOLDOWN and fades out over 800ms", () => {
    const initial = createInitialHudState(false);
    const triggered = reduceGestureEvent(
      initial,
      {
        type: "MIC_MUTE",
        state: "TRIGGERED",
        progress: 1,
        anchor: { x: 0.5, y: 0.4, z: 0 },
        timestamp: 2000,
        action: "MIC_TOGGLE",
      },
      2000,
    );

    // State machine transitions to COOLDOWN on next frame (2033ms)
    const duringCooldown = reduceGestureEvent(
      triggered,
      {
        type: "MIC_MUTE",
        state: "COOLDOWN",
        progress: 0,
        anchor: { x: 0.5, y: 0.4, z: 0 },
        timestamp: 2033,
      },
      2033,
    );

    const midFrame = computeHudRenderFrame(duringCooldown, 2400);
    expect(midFrame.isIdleClean).toBe(false);
    expect(midFrame.visual.visible).toBe(true);
    expect(midFrame.visual.state).toBe("TRIGGERED");
    expect(midFrame.visual.label).toBe("MIC MUTED");
    expect(midFrame.triggerProgress).toBeCloseTo(0.5, 4);
    expect(midFrame.triggerAlpha).toBeGreaterThan(0);
    expect(midFrame.triggerAlpha).toBeLessThan(1);

    // Once 800ms elapses, fades completely back to IDLE with nothing rendered
    const afterFade = computeHudRenderFrame(duringCooldown, 2800);
    expect(afterFade.isIdleClean).toBe(true);
    expect(afterFade.visual.visible).toBe(false);
    expect(afterFade.visual.state).toBe("IDLE");
    expect(afterFade.triggerAlpha).toBe(0);
  });

  it("maps CONTINUOUS_ACTIVE volume updates to radial gauge state with live percentage", () => {
    let state = createInitialHudState(false);
    state = reduceGestureEvent(
      state,
      {
        type: "PINCH_VOLUME",
        state: "CONTINUOUS_ACTIVE",
        progress: 1,
        anchor: { x: 0.6, y: 0.5, z: 0 },
        timestamp: 3000,
      },
      3000,
    );

    const update: ContinuousChannelUpdate = {
      channel: "volume",
      value: 0.72,
      active: true,
      timestamp: 3033,
    };
    state = reduceContinuousEvent(state, update, 3033);

    const activeFrame = computeHudRenderFrame(state, 3040);
    expect(activeFrame.isIdleClean).toBe(false);
    expect(activeFrame.visual.visible).toBe(true);
    expect(activeFrame.visual.state).toBe("CONTINUOUS_ACTIVE");
    expect(activeFrame.visual.volume).toBeCloseTo(0.72, 4);
    expect(activeFrame.continuousChannel).toBe("volume");

    // Deactivating continuous channel returns to clean IDLE
    state = reduceContinuousEvent(
      state,
      { channel: "volume", value: 0.72, active: false, timestamp: 3200 },
      3200,
    );
    const doneFrame = computeHudRenderFrame(state, 3210);
    expect(doneFrame.isIdleClean).toBe(true);
    expect(doneFrame.visual.visible).toBe(false);
  });

  it("renders Stark debug skeleton only when debugHud is enabled, unpaused, and 21 landmarks exist", () => {
    const landmarks = makeSampleLandmarks();
    let state = createInitialHudState(false);
    state = reduceLandmarksEvent(state, landmarks);

    // debugHud false -> skeleton not rendered
    expect(computeHudRenderFrame(state, 1000).shouldRenderSkeleton).toBe(false);

    // Enable debugHud via Settings event -> skeleton renders even in IDLE
    const settings: Settings = {
      enabled: {
        OPEN_PALM: true,
        SWIPE_LEFT: true,
        SWIPE_RIGHT: true,
        PINCH_VOLUME: true,
        MIC_MUTE: true,
        PEACE_SCROLL: true,
      },
      dwellScale: 1,
      debugHud: true,
    };
    state = reduceSettingsEvent(state, settings);
    const debugFrame = computeHudRenderFrame(state, 1020);
    expect(debugFrame.shouldRenderSkeleton).toBe(true);
    expect(debugFrame.isIdleClean).toBe(false);
    expect(debugFrame.visual.debugSkeleton).toHaveLength(21);

    // Pausing tracking clears active gestures and hides skeleton
    state = reduceTrackingEvent(state, { paused: true });
    const pausedFrame = computeHudRenderFrame(state, 1050);
    expect(pausedFrame.visual.paused).toBe(true);
    expect(pausedFrame.shouldRenderSkeleton).toBe(false);
    expect(pausedFrame.isIdleClean).toBe(true);
  });

  it("resolves human-readable HUD labels for all ActionIds and fallback gestures", () => {
    expect(resolveActionLabel("MIC_TOGGLE", "MIC_MUTE")).toBe("MIC MUTED");
    expect(resolveActionLabel("NEXT_SLIDE", "SWIPE_RIGHT")).toBe("NEXT SLIDE");
    expect(resolveActionLabel("PREV_SLIDE", "SWIPE_LEFT")).toBe("PREV SLIDE");
    expect(resolveActionLabel("PLAY_PAUSE", "OPEN_PALM")).toBe("PLAY/PAUSE");
    expect(resolveActionLabel("SKIP_FORWARD_10", "SWIPE_RIGHT")).toBe("SKIP +10s");
    expect(resolveActionLabel("SKIP_BACK_10", "SWIPE_LEFT")).toBe("SKIP -10s");
    expect(resolveActionLabel(undefined, "OPEN_PALM")).toBe("PLAY/PAUSE");
  });

  it("hides pointer ring when pointer mode is off or update is inactive", () => {
    let state = createInitialHudState(false);
    const activeUpdate: PointerUpdate = {
      x: 0.3,
      y: 0.4,
      phase: "hover",
      pinch: 0.2,
      active: true,
      timestamp: 1000,
    };

    // Pointer mode is off -> pointer should not render
    state = reducePointerEvent(state, activeUpdate);
    let frame = computeHudRenderFrame(state, 1016);
    expect(frame.pointer).toBeNull();
    expect(frame.isIdleClean).toBe(true);

    // Enable pointer mode -> active update renders
    state = reduceModeEvent(state, { pointer: true }, 1020);
    state = reducePointerEvent(state, activeUpdate);
    frame = computeHudRenderFrame(state, 1030);
    expect(frame.pointer).not.toBeNull();
    expect(frame.isIdleClean).toBe(false);

    // Inactive update -> pointer hidden
    state = reducePointerEvent(state, { ...activeUpdate, active: false });
    frame = computeHudRenderFrame(state, 2000); // after 800ms mode badge fade
    expect(frame.pointer).toBeNull();
    expect(frame.modeBadge).toBeNull();
    expect(frame.isIdleClean).toBe(true);
  });

  it("shrinks pointer radius and increases brightness as pinch goes from 0 to 1, preserving pressed and dragging phases", () => {
    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 1000);

    state = reducePointerEvent(state, {
      x: 0.25,
      y: 0.75,
      phase: "hover",
      pinch: 0,
      active: true,
      timestamp: 1010,
    });
    const hoverFrame = computeHudRenderFrame(state, 1020);
    expect(hoverFrame.pointer?.radius).toBeCloseTo(POINTER_RADIUS_MAX, 4);
    expect(hoverFrame.pointer?.brightness).toBeCloseTo(0.5, 4);
    expect(hoverFrame.pointer?.phase).toBe("hover");
    expect(hoverFrame.pointer?.x).toBeCloseTo(0.25, 4);
    expect(hoverFrame.pointer?.y).toBeCloseTo(0.75, 4);

    state = reducePointerEvent(state, {
      x: 0.8,
      y: 0.2,
      phase: "pressed",
      pinch: 1,
      active: true,
      timestamp: 1050,
    });
    const pressedFrame = computeHudRenderFrame(state, 1060);
    expect(pressedFrame.pointer?.radius).toBeCloseTo(POINTER_RADIUS_MIN, 4);
    expect(pressedFrame.pointer?.brightness).toBeCloseTo(1, 4);
    expect(pressedFrame.pointer?.phase).toBe("pressed");

    state = reducePointerEvent(state, {
      x: 0.85,
      y: 0.25,
      phase: "dragging",
      pinch: 0.5,
      active: true,
      timestamp: 1400,
    });
    const dragFrame = computeHudRenderFrame(state, 1410);
    expect(dragFrame.pointer?.phase).toBe("dragging");
    expect(dragFrame.pointer?.radius).toBeCloseTo(
      (POINTER_RADIUS_MAX + POINTER_RADIUS_MIN) / 2,
      4,
    );
    expect(dragFrame.pointer?.brightness).toBeCloseTo(0.75, 4);
  });

  it("shows POINTER MODE ON/OFF badge fading over 800ms on toggle and ignores duplicate mode events", () => {
    expect(MODE_BADGE_FADE_MS).toBe(800);
    let state = createInitialHudState(false);

    // Duplicate false -> no badge
    state = reduceModeEvent(state, { pointer: false }, 1000);
    expect(computeHudRenderFrame(state, 1010).modeBadge).toBeNull();

    // Toggle ON
    state = reduceModeEvent(state, { pointer: true }, 2000);
    const onStart = computeHudRenderFrame(state, 2000);
    expect(onStart.modeBadge?.label).toBe("POINTER MODE ON");
    expect(onStart.modeBadge?.alpha).toBe(1);
    expect(onStart.isIdleClean).toBe(false);

    const onMid = computeHudRenderFrame(state, 2500);
    expect(onMid.modeBadge?.label).toBe("POINTER MODE ON");
    expect(onMid.modeBadge?.alpha).toBeGreaterThan(0);
    expect(onMid.modeBadge?.alpha).toBeLessThan(1);

    const onEnd = computeHudRenderFrame(state, 2800);
    expect(onEnd.modeBadge).toBeNull();

    // Toggle OFF
    state = reduceModeEvent(state, { pointer: false }, 3000);
    const offStart = computeHudRenderFrame(state, 3050);
    expect(offStart.modeBadge?.label).toBe("POINTER MODE OFF");
    expect(offStart.modeBadge?.alpha).toBe(1);

    const offEnd = computeHudRenderFrame(state, 3800);
    expect(offEnd.modeBadge).toBeNull();
    expect(offEnd.isIdleClean).toBe(true);
  });

  it("hides pointer ring when tracking is paused", () => {
    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 1000);
    state = reducePointerEvent(state, {
      x: 0.5,
      y: 0.5,
      phase: "hover",
      pinch: 0.3,
      active: true,
      timestamp: 1010,
    });

    state = reduceTrackingEvent(state, { paused: true });
    const pausedFrame = computeHudRenderFrame(state, 1020);
    expect(pausedFrame.pointer).toBeNull();
    expect(pausedFrame.isIdleClean).toBe(true);
  });

  it("exports pointer v2 fade and coasting constants", () => {
    expect(POINTER_FADE_IN_MS).toBe(120);
    expect(POINTER_FADE_OUT_MS).toBe(400);
    expect(POINTER_COASTING_ALPHA).toBe(0.5);
  });

  it("fades pointer ring in over 120ms when becoming active", () => {
    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 0);
    state = reducePointerEvent(
      state,
      {
        x: 0.4,
        y: 0.6,
        phase: "hover",
        pinch: 0.1,
        active: true,
        tracking: "live",
        timestamp: 1000,
      },
      1000,
    );

    const startFrame = computeHudRenderFrame(state, 1000);
    expect(startFrame.pointer?.alpha).toBeCloseTo(0, 4);
    expect(startFrame.pointer?.dashed).toBe(false);
    expect(startFrame.pointer?.tracking).toBe("live");

    const midFrame = computeHudRenderFrame(state, 1060);
    expect(midFrame.pointer?.alpha).toBeCloseTo(0.5, 4);

    const fullFrame = computeHudRenderFrame(state, 1120);
    expect(fullFrame.pointer?.alpha).toBeCloseTo(1, 4);

    const steadyFrame = computeHudRenderFrame(state, 1500);
    expect(steadyFrame.pointer?.alpha).toBeCloseTo(1, 4);
  });

  it("fades pointer ring out over 400ms on active=false while keeping last position", () => {
    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 0);
    state = reducePointerEvent(
      state,
      {
        x: 0.72,
        y: 0.34,
        phase: "hover",
        pinch: 0.25,
        active: true,
        timestamp: 1000,
      },
      1000,
    );

    // Fully faded in at 1200ms, then hand is lost
    state = reducePointerEvent(
      state,
      {
        x: 0,
        y: 0,
        phase: "hover",
        pinch: 0,
        active: false,
        timestamp: 1200,
      },
      1200,
    );

    const fadeStart = computeHudRenderFrame(state, 1200);
    expect(fadeStart.pointer).not.toBeNull();
    expect(fadeStart.pointer?.x).toBeCloseTo(0.72, 4);
    expect(fadeStart.pointer?.y).toBeCloseTo(0.34, 4);
    expect(fadeStart.pointer?.alpha).toBeCloseTo(1, 4);

    const fadeMid = computeHudRenderFrame(state, 1400);
    expect(fadeMid.pointer).not.toBeNull();
    expect(fadeMid.pointer?.x).toBeCloseTo(0.72, 4);
    expect(fadeMid.pointer?.y).toBeCloseTo(0.34, 4);
    expect(fadeMid.pointer?.alpha).toBeCloseTo(0.5, 4);
    expect(fadeMid.isIdleClean).toBe(false);

    // Repeated active=false updates must not reset the 400ms fade-out timer
    state = reducePointerEvent(
      state,
      {
        x: 0,
        y: 0,
        phase: "hover",
        pinch: 0,
        active: false,
        timestamp: 1450,
      },
      1450,
    );
    const fadeThreeQuarter = computeHudRenderFrame(state, 1500);
    expect(fadeThreeQuarter.pointer?.alpha).toBeCloseTo(0.25, 4);

    const fadeDone = computeHudRenderFrame(state, 1600);
    expect(fadeDone.pointer).toBeNull();
    expect(fadeDone.isIdleClean).toBe(true);
  });

  it("draws coasting pointer ring dimmed at 50% alpha and dashed, preserving pressed and dragging states", () => {
    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 0);
    state = reducePointerEvent(
      state,
      {
        x: 0.5,
        y: 0.5,
        phase: "dragging",
        pinch: 0.8,
        active: true,
        tracking: "live",
        timestamp: 1000,
      },
      1000,
    );

    const liveFrame = computeHudRenderFrame(state, 1200);
    expect(liveFrame.pointer?.alpha).toBeCloseTo(1, 4);
    expect(liveFrame.pointer?.dashed).toBe(false);
    expect(liveFrame.pointer?.tracking).toBe("live");
    expect(liveFrame.pointer?.phase).toBe("dragging");

    state = reducePointerEvent(
      state,
      {
        x: 0.52,
        y: 0.51,
        phase: "dragging",
        pinch: 0.8,
        active: true,
        tracking: "coasting",
        timestamp: 1250,
      },
      1250,
    );
    const coastDragFrame = computeHudRenderFrame(state, 1260);
    expect(coastDragFrame.pointer?.alpha).toBeCloseTo(0.5, 4);
    expect(coastDragFrame.pointer?.dashed).toBe(true);
    expect(coastDragFrame.pointer?.tracking).toBe("coasting");
    expect(coastDragFrame.pointer?.phase).toBe("dragging");

    state = reducePointerEvent(
      state,
      {
        x: 0.52,
        y: 0.51,
        phase: "pressed",
        pinch: 0.9,
        active: true,
        tracking: "coasting",
        timestamp: 1280,
      },
      1280,
    );
    const coastPressedFrame = computeHudRenderFrame(state, 1290);
    expect(coastPressedFrame.pointer?.alpha).toBeCloseTo(0.5, 4);
    expect(coastPressedFrame.pointer?.dashed).toBe(true);
    expect(coastPressedFrame.pointer?.phase).toBe("pressed");

    // Regaining live tracking does not restart fade-in
    state = reducePointerEvent(
      state,
      {
        x: 0.55,
        y: 0.52,
        phase: "dragging",
        pinch: 0.8,
        active: true,
        tracking: "live",
        timestamp: 1300,
      },
      1300,
    );
    const resumedFrame = computeHudRenderFrame(state, 1305);
    expect(resumedFrame.pointer?.alpha).toBeCloseTo(1, 4);
    expect(resumedFrame.pointer?.dashed).toBe(false);
    expect(resumedFrame.pointer?.tracking).toBe("live");
  });

  it("does not render a fade-out ring when active=false arrives with no prior active pointer", () => {
    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 0);
    state = reducePointerEvent(
      state,
      {
        x: 0.5,
        y: 0.5,
        phase: "hover",
        pinch: 0,
        active: false,
        timestamp: 2000,
      },
      2000,
    );
    const frame = computeHudRenderFrame(state, 2050);
    expect(frame.pointer).toBeNull();
    expect(frame.isIdleClean).toBe(true);
  });

  it("maps pointer windowAction to CLOSE (red) / MAXIMISE / MINIMISE (cyan) ring state", () => {
    expect(POINTER_WINDOW_ACTION_FLASH_MS).toBe(700);

    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 0);

    state = reducePointerEvent(
      state,
      {
        x: 0.4,
        y: 0.6,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: { kind: "close", progress: 0.45 },
        timestamp: 1000,
      },
      1000,
    );
    const closeFrame = computeHudRenderFrame(state, 1000);
    expect(closeFrame.pointerWindowAction).toEqual({
      kind: "close",
      progress: 0.45,
      label: "CLOSE",
      x: 0.4,
      y: 0.6,
      accent: "red",
    });
    expect(closeFrame.isIdleClean).toBe(false);

    state = reducePointerEvent(
      state,
      {
        x: 0.5,
        y: 0.5,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: { kind: "maximize", progress: 0.6 },
        timestamp: 1100,
      },
      1100,
    );
    const maxFrame = computeHudRenderFrame(state, 1100);
    expect(maxFrame.pointerWindowAction).toEqual({
      kind: "maximize",
      progress: 0.6,
      label: "MAXIMISE",
      x: 0.5,
      y: 0.5,
      accent: "cyan",
    });

    state = reducePointerEvent(
      state,
      {
        x: 0.55,
        y: 0.45,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: { kind: "minimize", progress: 0.75 },
        timestamp: 1200,
      },
      1200,
    );
    const minFrame = computeHudRenderFrame(state, 1200);
    expect(minFrame.pointerWindowAction).toEqual({
      kind: "minimize",
      progress: 0.75,
      label: "MINIMISE",
      x: 0.55,
      y: 0.45,
      accent: "cyan",
    });
  });

  it("shows a 700ms confirmation flash when windowAction transitions from ~1 to null, and none when cancelled early", () => {
    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 0);

    // Cancelled early at progress 0.5 -> no flash
    state = reducePointerEvent(
      state,
      {
        x: 0.4,
        y: 0.4,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: { kind: "close", progress: 0.5 },
        timestamp: 1000,
      },
      1000,
    );
    state = reducePointerEvent(
      state,
      {
        x: 0.4,
        y: 0.4,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: null,
        timestamp: 1050,
      },
      1050,
    );
    expect(computeHudRenderFrame(state, 1050).pointerWindowActionFlash).toBeNull();

    // Completed at ~1 -> 700ms flash
    state = reducePointerEvent(
      state,
      {
        x: 0.62,
        y: 0.38,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: { kind: "maximize", progress: 0.98 },
        timestamp: 2000,
      },
      2000,
    );
    state = reducePointerEvent(
      state,
      {
        x: 0.62,
        y: 0.38,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: null,
        timestamp: 2020,
      },
      2020,
    );

    const flashStart = computeHudRenderFrame(state, 2020);
    expect(flashStart.pointerWindowAction).toBeNull();
    expect(flashStart.pointerWindowActionFlash).toEqual({
      kind: "maximize",
      label: "MAXIMISED",
      x: 0.62,
      y: 0.38,
      alpha: 1,
      accent: "cyan",
    });

    const flashMid = computeHudRenderFrame(state, 2370);
    expect(flashMid.pointerWindowActionFlash?.alpha).toBeGreaterThan(0);
    expect(flashMid.pointerWindowActionFlash?.alpha).toBeLessThan(1);

    const flashDone = computeHudRenderFrame(state, 2720);
    expect(flashDone.pointerWindowActionFlash).toBeNull();
  });

  it("suppresses skeleton, pointer ring, gestures, and modeBadge while app mode is idle", () => {
    let state = createInitialHudState(true);
    state = reduceModeEvent(state, { pointer: true }, 100);
    state = reduceLandmarksEvent(
      state,
      Array.from({ length: 21 }, (_, i) => ({ x: 0.5, y: 0.5 - i * 0.01, z: 0 })),
    );
    state = reducePointerEvent(
      state,
      {
        x: 0.4,
        y: 0.4,
        phase: "hover",
        pinch: 0.2,
        active: true,
        timestamp: 200,
      },
      200,
    );

    const activeFrame = computeHudRenderFrame(state, 250);
    expect(activeFrame.shouldRenderSkeleton).toBe(true);
    expect(activeFrame.pointer).not.toBeNull();
    expect(activeFrame.isIdleClean).toBe(false);

    state = reduceHudAppModeEvent(state, { mode: "idle" });
    const idleFrame = computeHudRenderFrame(state, 300);
    expect(idleFrame.shouldRenderSkeleton).toBe(false);
    expect(idleFrame.pointer).toBeNull();
    expect(idleFrame.pointerWindowAction).toBeNull();
    expect(idleFrame.pointerWindowActionFlash).toBeNull();
    expect(idleFrame.modeBadge).toBeNull();
    expect(idleFrame.visual.visible).toBe(false);
    expect(idleFrame.isIdleClean).toBe(true);

    // Returning to normal re-enables skeleton when debugHud is on
    state = reduceHudAppModeEvent(state, { mode: "normal" });
    state = reduceLandmarksEvent(
      state,
      Array.from({ length: 21 }, (_, i) => ({ x: 0.5, y: 0.5 - i * 0.01, z: 0 })),
    );
    expect(computeHudRenderFrame(state, 350).shouldRenderSkeleton).toBe(true);
  });
});
