import { describe, expect, it } from "vitest";
import type { PerfStats, WindowInfo, WindowUpdate } from "../contracts/gestures";
import {
  APP_MODE_TOAST_MS,
  DESKTOP_CHEVRON_FLASH_MS,
  DESKTOP_HINT,
  HINT_DURATION_MS,
  HINT_TEXT,
  MODE_SWITCH_FADE_MS,
  SWIPE_CHEVRON_FLASH_MS,
  SWIPE_PROGRESS_EVENT,
  SWIPE_PROGRESS_FADE_MS,
  SWIPE_SWITCHER_HINT,
  WINDOW_BADGE_FADE_MS,
  WINDOW_COASTING_ALPHA,
  WINDOW_COMMAND_EVENT,
  WINDOW_LIST_EVENT,
  computeWindowHudRenderFrame,
  createInitialWindowHudState,
  reduceAppModeEvent,
  reduceModeSwitchEvent,
  reduceSwipeProgressEvent,
  reduceWindowCommandEvent,
  reduceWindowListEvent,
  reduceWindowModeEvent,
  reduceWindowPerfEvent,
  reduceWindowTrackingEvent,
  reduceWindowUpdateEvent,
  truncateWindowTitle,
} from "./windowHudState";

function makeWindowUpdate(overrides: Partial<WindowUpdate> = {}): WindowUpdate {
  return {
    phase: "idle",
    selectedIndex: 0,
    windowCount: 0,
    progress: 0,
    dragDx: 0,
    dragDy: 0,
    snapZone: null,
    launcherIndex: 0,
    tileCount: 0,
    hand: { x: 0.5, y: 0.5, z: 0 },
    tracking: "live",
    timestamp: 1000,
    ...overrides,
  };
}

const SAMPLE_WINDOWS: WindowInfo[] = [
  {
    id: "1",
    app: "Cursor",
    title: "hudRenderer.ts — jarvis_hand",
    frontmost: true,
    bounds: { x: 0.05, y: 0.1, w: 0.5, h: 0.7 },
  },
  {
    id: "2",
    app: "Google Chrome",
    title: "AirDeck Architecture Specification Document With Very Long Title",
    frontmost: false,
    bounds: { x: 0.45, y: 0.15, w: 0.5, h: 0.75 },
  },
  { id: "3", app: "Ghostty", title: "zsh", frontmost: false },
];

describe("windowHudState", () => {
  it("exports frozen window HUD event and timing constants", () => {
    expect(WINDOW_LIST_EVENT).toBe("airdeck://window-list");
    expect(WINDOW_COMMAND_EVENT).toBe("airdeck://window-command");
    expect(WINDOW_COASTING_ALPHA).toBe(0.5);
    expect(WINDOW_BADGE_FADE_MS).toBe(800);
    expect(DESKTOP_CHEVRON_FLASH_MS).toBe(300);
    expect(DESKTOP_HINT).toBe("swipe left/right to change desktop");
    expect(SWIPE_PROGRESS_EVENT).toBe("airdeck://swipe-progress");
    expect(SWIPE_PROGRESS_FADE_MS).toBe(200);
  });

  it("is idle clean when windowMode is off and badges have faded, and not idle clean while windowMode is on (status panel)", () => {
    const initial = createInitialWindowHudState();
    const frame0 = computeWindowHudRenderFrame(initial, 1000);
    expect(frame0.isIdleClean).toBe(true);
    expect(frame0.switcher).toBeNull();
    expect(frame0.grab).toBeNull();
    expect(frame0.confirmClose).toBeNull();
    expect(frame0.desktop).toBeNull();
    expect(frame0.statusPanel).toBeNull();

    let state = reduceWindowModeEvent(initial, { window: true }, 1000);
    state = reduceWindowUpdateEvent(state, makeWindowUpdate({ phase: "idle" }), 2000);
    const frameWhileOn = computeWindowHudRenderFrame(state, 2000);
    expect(frameWhileOn.isIdleClean).toBe(false);
    expect(frameWhileOn.statusPanel).not.toBeNull();

    state = reduceWindowModeEvent(state, { window: false }, 3000);
    const frameAfterOffFade = computeWindowHudRenderFrame(state, 3900);
    expect(frameAfterOffFade.isIdleClean).toBe(true);
    expect(frameAfterOffFade.statusPanel).toBeNull();
  });

  it("shows WINDOW MODE ON/OFF badge fading over 800ms and ignores duplicate mode events", () => {
    const initial = createInitialWindowHudState();
    const onState = reduceWindowModeEvent(initial, { window: true }, 1000);

    const midOn = computeWindowHudRenderFrame(onState, 1400);
    expect(midOn.modeBadge).not.toBeNull();
    expect(midOn.modeBadge?.label).toBe("WINDOW MODE ON");
    expect(midOn.modeBadge?.windowMode).toBe(true);
    expect(midOn.modeBadge?.alpha).toBeGreaterThan(0);
    expect(midOn.modeBadge?.alpha).toBeLessThan(1);

    const dupOn = reduceWindowModeEvent(onState, { window: true }, 1200);
    expect(dupOn).toBe(onState);

    const afterFade = computeWindowHudRenderFrame(onState, 1800);
    expect(afterFade.modeBadge).toBeNull();

    // Turning OFF clears active update and emits WINDOW MODE OFF badge
    const withSelecting = reduceWindowUpdateEvent(
      onState,
      makeWindowUpdate({ phase: "selecting", windowCount: 2 }),
      1500,
    );
    const offState = reduceWindowModeEvent(withSelecting, { window: false }, 1600);
    const midOff = computeWindowHudRenderFrame(offState, 1700);
    expect(midOff.switcher).toBeNull();
    expect(midOff.modeBadge?.label).toBe("WINDOW MODE OFF");
    expect(midOff.modeBadge?.windowMode).toBe(false);
  });

  it("maps selecting phase with window list, truncated titles, selectedIndex, and no dwell progress", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "selecting",
        selectedIndex: 1,
        windowCount: 3,
        progress: 0.65,
        hand: { x: 0.4, y: 0.3, z: 0 },
      }),
      2000,
    );

    const frame = computeWindowHudRenderFrame(state, 2000);
    expect(frame.isIdleClean).toBe(false);
    expect(frame.overlayAlpha).toBe(1);
    expect(frame.switcher).not.toBeNull();
    expect(frame.switcher?.selectedIndex).toBe(1);
    expect(frame.switcher?.flashSide).toBeNull();
    expect(frame.switcher?.flashAlpha).toBe(0);
    expect(frame.switcher?.items).toHaveLength(3);
    expect(frame.switcher?.items[0].app).toBe("Cursor");
    expect(frame.switcher?.items[1].title.length).toBeLessThanOrEqual(24);
    expect(frame.switcher?.items[1].title.endsWith("…")).toBe(true);
    expect(frame.hand).toEqual({ x: 0.4, y: 0.3, z: 0 });
  });

  it("maps grabbing phase with dragDx/dragDy and snapZone", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "grabbing",
        dragDx: 0.25,
        dragDy: -0.15,
        snapZone: "right",
        hand: { x: 0.91, y: 0.5, z: 0 },
      }),
      2000,
    );

    const frame = computeWindowHudRenderFrame(state, 2000);
    expect(frame.isIdleClean).toBe(false);
    expect(frame.grab).toEqual({
      dragDx: 0.25,
      dragDy: -0.15,
      snapZone: "right",
    });
  });

  it("maps confirm_close phase with red ring progress and cancel hint", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "confirm_close",
        progress: 0.72,
        hand: { x: 0.6, y: 0.45, z: 0 },
      }),
      2000,
    );

    const frame = computeWindowHudRenderFrame(state, 2000);
    expect(frame.isIdleClean).toBe(false);
    expect(frame.confirmClose).toEqual({
      progress: 0.72,
      anchor: { x: 0.6, y: 0.45, z: 0 },
      label: "MINIMISE WINDOW",
      sublabel: "open hand to cancel",
    });
  });

  it("maps desktop phase with DESKTOP pill, hint, and 300ms chevron flash on switch_desktop", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "desktop",
        hand: { x: 0.4, y: 0.5, z: 0 },
      }),
      1000,
    );

    const idleDesktop = computeWindowHudRenderFrame(state, 1000);
    expect(idleDesktop.isIdleClean).toBe(false);
    expect(idleDesktop.hoverHint).toBe("swipe left/right to change desktop");
    expect(idleDesktop.desktop).toEqual({
      label: "DESKTOP",
      flashSide: null,
      flashAlpha: 0,
      swipeProgress: null,
    });

    // switch_desktop right flashes right chevron for 300ms
    state = reduceWindowCommandEvent(
      state,
      { type: "switch_desktop", direction: "right" },
      1200,
    );
    const rightStart = computeWindowHudRenderFrame(state, 1200);
    expect(rightStart.desktop?.flashSide).toBe("right");
    expect(rightStart.desktop?.flashAlpha).toBeCloseTo(1, 4);

    const rightMid = computeWindowHudRenderFrame(state, 1350);
    expect(rightMid.desktop?.flashSide).toBe("right");
    expect(rightMid.desktop?.flashAlpha).toBeCloseTo(0.5, 4);

    const rightEnd = computeWindowHudRenderFrame(state, 1500);
    expect(rightEnd.desktop?.flashSide).toBeNull();
    expect(rightEnd.desktop?.flashAlpha).toBe(0);

    // switch_desktop left flashes left chevron for 300ms
    state = reduceWindowCommandEvent(
      state,
      { type: "switch_desktop", direction: "left" },
      1600,
    );
    const leftStart = computeWindowHudRenderFrame(state, 1600);
    expect(leftStart.desktop?.flashSide).toBe("left");
    expect(leftStart.desktop?.flashAlpha).toBeCloseTo(1, 4);

    // Leaving desktop phase clears any active flash
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "idle" }),
      1650,
    );
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "desktop" }),
      1660,
    );
    expect(computeWindowHudRenderFrame(state, 1660).desktop?.flashSide).toBeNull();
  });

  it("triggers 800ms flash badges for new_window and mission_control", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);

    // new_window dwell then commit
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "new_window", progress: 0.4 }),
      1000,
    );
    const dwellFrame = computeWindowHudRenderFrame(state, 1000);
    expect(dwellFrame.newWindowDwell).not.toBeNull();
    expect(dwellFrame.newWindowDwell?.progress).toBeCloseTo(0.4, 4);

    state = reduceWindowCommandEvent(state, { type: "new_window" }, 1500);
    const nwMid = computeWindowHudRenderFrame(state, 1900);
    expect(nwMid.flashBadge?.label).toBe("NEW WINDOW");
    expect(nwMid.flashBadge?.alpha).toBeGreaterThan(0);

    const nwAfter = computeWindowHudRenderFrame(state, 2300);
    expect(nwAfter.flashBadge).toBeNull();

    // mission_control command
    state = reduceWindowCommandEvent(
      state,
      { type: "mission_control", kind: "all" },
      3000,
    );
    const mcMid = computeWindowHudRenderFrame(state, 3400);
    expect(mcMid.flashBadge?.label).toBe("MISSION CONTROL");
    expect(mcMid.flashBadge?.alpha).toBeGreaterThan(0);

    const mcAfter = computeWindowHudRenderFrame(state, 3800);
    expect(mcAfter.flashBadge).toBeNull();
  });

  it("draws everything at 50% alpha while coasting", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "selecting",
        selectedIndex: 0,
        windowCount: 3,
        tracking: "coasting",
      }),
      2000,
    );

    const frame = computeWindowHudRenderFrame(state, 2000);
    expect(frame.overlayAlpha).toBe(0.5);
    expect(frame.tracking).toBe("coasting");
  });

  it("clears all window HUD visuals when tracking is paused", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "confirm_close", progress: 0.8 }),
      1000,
    );
    state = reduceWindowCommandEvent(
      state,
      { type: "mission_control", kind: "app" },
      1000,
    );

    state = reduceWindowTrackingEvent(state, { paused: true });
    const frame = computeWindowHudRenderFrame(state, 1200);
    expect(frame.isIdleClean).toBe(true);
    expect(frame.confirmClose).toBeNull();
    expect(frame.flashBadge).toBeNull();
    expect(frame.modeBadge).toBeNull();
  });

  it("truncates long window titles cleanly", () => {
    expect(truncateWindowTitle("Short title", 24)).toBe("Short title");
    expect(truncateWindowTitle("A very long window title that exceeds limit", 20)).toBe(
      "A very long window …",
    );
  });

  it("produces targetFrame from WindowInfo.bounds during selecting and follows dragDx/dragDy during grabbing", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);

    // selecting index 1 -> Google Chrome bounds
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "selecting",
        selectedIndex: 1,
        windowCount: 3,
        progress: 0.4,
      }),
      1000,
    );
    const selFrame = computeWindowHudRenderFrame(state, 1000);
    expect(selFrame.targetFrame).toEqual({
      bounds: { x: 0.45, y: 0.15, w: 0.5, h: 0.75 },
      app: "Google Chrome",
      title: "AirDeck Architecture Specification Document With Very Long Title",
      isDragging: false,
    });

    // selecting index 2 -> no bounds on Ghostty -> targetFrame is null
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "selecting",
        selectedIndex: 2,
        windowCount: 3,
      }),
      1100,
    );
    expect(computeWindowHudRenderFrame(state, 1100).targetFrame).toBeNull();

    // grabbing -> frontmost window (Cursor) shifted by dragDx/dragDy
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "grabbing",
        dragDx: 0.2,
        dragDy: -0.05,
        snapZone: null,
      }),
      1200,
    );
    const grabFrame = computeWindowHudRenderFrame(state, 1200);
    expect(grabFrame.targetFrame).not.toBeNull();
    expect(grabFrame.targetFrame?.app).toBe("Cursor");
    expect(grabFrame.targetFrame?.isDragging).toBe(true);
    expect(grabFrame.targetFrame?.bounds.x).toBeCloseTo(0.25, 4);
    expect(grabFrame.targetFrame?.bounds.y).toBeCloseTo(0.05, 4);
    expect(grabFrame.targetFrame?.bounds.w).toBeCloseTo(0.5, 4);
    expect(grabFrame.targetFrame?.bounds.h).toBeCloseTo(0.7, 4);
  });

  it("populates statusPanel with perf stats, tracking label, and NO WINDOWS FOUND warning after refresh", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 1000);

    const perf: PerfStats = {
      fps: 58.6,
      inferMs: 11.4,
      delegate: "GPU",
      handFound: true,
      mode: "window",
    };
    state = reduceWindowPerfEvent(state, perf);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "idle", tracking: "lost", windowCount: 0 }),
      1200,
    );

    // Before refresh, noWindowsWarning is false
    const beforeRefresh = computeWindowHudRenderFrame(state, 1200);
    expect(beforeRefresh.statusPanel).toEqual({
      modeLabel: "WINDOW MODE",
      phase: "idle",
      trackingLabel: "NO HAND",
      trackingState: "lost",
      windowCount: 0,
      noWindowsWarning: false,
      fps: 59,
      inferMs: 11,
      delegate: "GPU",
    });

    // After empty refresh, noWindowsWarning becomes true
    state = reduceWindowListEvent(state, []);
    const afterEmptyRefresh = computeWindowHudRenderFrame(state, 1300);
    expect(afterEmptyRefresh.statusPanel?.noWindowsWarning).toBe(true);

    // After non-empty refresh, noWindowsWarning becomes false and tracking LIVE/COASTING maps
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "selecting", tracking: "coasting", windowCount: 3 }),
      1400,
    );
    const afterRefresh = computeWindowHudRenderFrame(state, 1400);
    expect(afterRefresh.statusPanel?.noWindowsWarning).toBe(false);
    expect(afterRefresh.statusPanel?.windowCount).toBe(3);
    expect(afterRefresh.statusPanel?.trackingLabel).toBe("COASTING");
    expect(afterRefresh.statusPanel?.phase).toBe("selecting");
  });

  it("shows the 8-second gesture hint line after Window Mode turns on and hides it after 8s", () => {
    expect(HINT_DURATION_MS).toBe(8000);
    const initial = createInitialWindowHudState();
    const onState = reduceWindowModeEvent(initial, { window: true }, 1000);

    const earlyFrame = computeWindowHudRenderFrame(onState, 2000);
    expect(earlyFrame.hint).not.toBeNull();
    expect(earlyFrame.hint?.text).toBe(HINT_TEXT);
    expect(HINT_TEXT).toBe(
      "two fingers = choose window / three fingers = desktop",
    );
    expect(earlyFrame.hint?.alpha).toBe(1);

    const fadingFrame = computeWindowHudRenderFrame(onState, 8600);
    expect(fadingFrame.hint).not.toBeNull();
    expect(fadingFrame.hint?.alpha).toBeGreaterThan(0);
    expect(fadingFrame.hint?.alpha).toBeLessThan(1);

    const expiredFrame = computeWindowHudRenderFrame(onState, 9000);
    expect(expiredFrame.hint).toBeNull();
  });

  it("supports Window Mode v6 swipe-to-step selecting: cursor is always null, shows v6 swipe hint, targetFrame matches selectedIndex", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "selecting",
        selectedIndex: 1,
        cursor: { x: 0.62, y: 0.42 },
        windowCount: 3,
        progress: 0.55,
      }),
      2000,
    );

    const frame = computeWindowHudRenderFrame(state, 2000);
    expect(frame.cursor).toBeNull();
    expect(frame.targetFrame?.app).toBe("Google Chrome");
    expect(frame.switcher?.selectedIndex).toBe(1);
    expect(SWIPE_SWITCHER_HINT).toBe(
      "swipe left/right - lower fingers to select - swipe back to first = cancel",
    );
    expect(frame.hoverHint).toBe(SWIPE_SWITCHER_HINT);
  });

  it("flashes left or right chevron for 150ms when selectedIndex changes in selecting", () => {
    expect(SWIPE_CHEVRON_FLASH_MS).toBe(150);
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);

    // Entering selecting does not flash
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "selecting", selectedIndex: 1, windowCount: 3 }),
      1000,
    );
    expect(computeWindowHudRenderFrame(state, 1000).switcher?.flashSide).toBeNull();

    // Stepping right (1 -> 2) flashes right chevron for 150ms
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "selecting", selectedIndex: 2, windowCount: 3 }),
      1200,
    );
    const rightStart = computeWindowHudRenderFrame(state, 1200);
    expect(rightStart.switcher?.flashSide).toBe("right");
    expect(rightStart.switcher?.flashAlpha).toBeCloseTo(1, 4);

    const rightMid = computeWindowHudRenderFrame(state, 1275);
    expect(rightMid.switcher?.flashSide).toBe("right");
    expect(rightMid.switcher?.flashAlpha).toBeCloseTo(0.5, 4);

    const rightEnd = computeWindowHudRenderFrame(state, 1350);
    expect(rightEnd.switcher?.flashSide).toBeNull();
    expect(rightEnd.switcher?.flashAlpha).toBe(0);

    // Stepping left (2 -> 0) flashes left chevron for 150ms
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "selecting", selectedIndex: 0, windowCount: 3 }),
      1500,
    );
    const leftStart = computeWindowHudRenderFrame(state, 1500);
    expect(leftStart.switcher?.flashSide).toBe("left");
    expect(leftStart.switcher?.flashAlpha).toBeCloseTo(1, 4);

    // Leaving selecting clears any active flash
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "idle", selectedIndex: 0, windowCount: 3 }),
      1550,
    );
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "selecting", selectedIndex: 1, windowCount: 3 }),
      1560,
    );
    expect(computeWindowHudRenderFrame(state, 1560).switcher?.flashSide).toBeNull();
  });

  it("follows dragDx/dragDy on the selected window when grabbing from selecting", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);

    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "grabbing",
        selectedIndex: 1,
        dragDx: -0.1,
        dragDy: 0.05,
        snapZone: null,
      }),
      1200,
    );
    const grabFrame = computeWindowHudRenderFrame(state, 1200);
    expect(grabFrame.targetFrame?.app).toBe("Google Chrome");
    expect(grabFrame.targetFrame?.isDragging).toBe(true);
    expect(grabFrame.targetFrame?.bounds.x).toBeCloseTo(0.35, 4);
    expect(grabFrame.targetFrame?.bounds.y).toBeCloseTo(0.2, 4);
  });

  it("omits targetFrame when selectedIndex is -1 and keeps cursor null outside selecting", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);

    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "selecting",
        selectedIndex: -1,
        cursor: null,
        windowCount: 3,
      }),
      2000,
    );
    const frameNeg = computeWindowHudRenderFrame(state, 2000);
    expect(frameNeg.cursor).toBeNull();
    expect(frameNeg.targetFrame).toBeNull();
    expect(frameNeg.hoverHint).toBe(SWIPE_SWITCHER_HINT);

    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "grabbing",
        cursor: { x: 0.5, y: 0.5 },
        dragDx: 0.1,
        dragDy: 0.1,
      }),
      2200,
    );
    const grabFrame = computeWindowHudRenderFrame(state, 2200);
    expect(grabFrame.cursor).toBeNull();
    expect(grabFrame.hoverHint).toBeNull();
  });

  it("tracks swipe-progress in selecting phase and fades out over 200ms after null", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "selecting", selectedIndex: 1, windowCount: 3 }),
      1000,
    );

    // Active swipe progress right (clamped)
    state = reduceSwipeProgressEvent(
      state,
      { direction: "right", progress: 0.65 },
      1100,
    );
    const activeFrame = computeWindowHudRenderFrame(state, 1100);
    expect(activeFrame.switcher?.swipeProgress).toEqual({
      direction: "right",
      progress: 0.65,
      alpha: 1,
    });

    // Null starts 200ms fade-out, preserving last progress
    state = reduceSwipeProgressEvent(
      state,
      { direction: null, progress: 0 },
      1200,
    );
    const midFade = computeWindowHudRenderFrame(state, 1300);
    expect(midFade.switcher?.swipeProgress?.direction).toBe("right");
    expect(midFade.switcher?.swipeProgress?.progress).toBeCloseTo(0.65, 4);
    expect(midFade.switcher?.swipeProgress?.alpha).toBeCloseTo(0.5, 4);

    // Repeated null does not reset fade timer
    state = reduceSwipeProgressEvent(
      state,
      { direction: null, progress: 0 },
      1350,
    );
    const afterFade = computeWindowHudRenderFrame(state, 1400);
    expect(afterFade.switcher?.swipeProgress).toBeNull();
  });

  it("tracks swipe-progress in desktop phase and clears on phase exit or pause", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "desktop" }),
      1000,
    );

    state = reduceSwipeProgressEvent(
      state,
      { direction: "left", progress: 1.4 },
      1100,
    );
    const activeFrame = computeWindowHudRenderFrame(state, 1100);
    expect(activeFrame.desktop?.swipeProgress).toEqual({
      direction: "left",
      progress: 1,
      alpha: 1,
    });

    // Null fades over 200ms
    state = reduceSwipeProgressEvent(
      state,
      { direction: null, progress: 0 },
      1200,
    );
    expect(computeWindowHudRenderFrame(state, 1300).desktop?.swipeProgress?.alpha).toBeCloseTo(
      0.5,
      4,
    );
    expect(computeWindowHudRenderFrame(state, 1400).desktop?.swipeProgress).toBeNull();

    // Leaving desktop phase clears active swipeProgress immediately
    state = reduceSwipeProgressEvent(
      state,
      { direction: "right", progress: 0.5 },
      1500,
    );
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "idle" }),
      1550,
    );
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "desktop" }),
      1560,
    );
    expect(computeWindowHudRenderFrame(state, 1560).desktop?.swipeProgress).toBeNull();

    // Pausing clears active swipeProgress
    state = reduceSwipeProgressEvent(
      state,
      { direction: "left", progress: 0.4 },
      1600,
    );
    state = reduceWindowTrackingEvent(state, { paused: true });
    state = reduceWindowTrackingEvent(state, { paused: false });
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "desktop" }),
      1650,
    );
    expect(computeWindowHudRenderFrame(state, 1650).desktop?.swipeProgress).toBeNull();
  });

  it("marks minimised windows in switcher items, shows 'release to restore' hint when selected, and keeps targetFrame null when bounds are undefined", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, [
      {
        id: "vis-1",
        app: "Cursor",
        title: "main.ts",
        frontmost: true,
        bounds: { x: 0.1, y: 0.1, w: 0.5, h: 0.7 },
        minimized: false,
      },
      {
        id: "min-1",
        app: "Notes",
        title: "Scratchpad",
        frontmost: false,
        bounds: undefined,
        minimized: true,
      },
    ]);

    // Visible window selected -> normal switcher hint + targetFrame
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "selecting", selectedIndex: 0, windowCount: 2 }),
      500,
    );
    const visFrame = computeWindowHudRenderFrame(state, 500);
    expect(visFrame.switcher?.items[0].minimized).toBe(false);
    expect(visFrame.switcher?.items[1].minimized).toBe(true);
    expect(visFrame.hoverHint).toBe(
      "swipe left/right - lower fingers to select - swipe back to first = cancel",
    );
    expect(visFrame.targetFrame).not.toBeNull();

    // Minimised window selected -> 'release to restore' hint + no targetFrame
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "selecting", selectedIndex: 1, windowCount: 2 }),
      600,
    );
    const minFrame = computeWindowHudRenderFrame(state, 600);
    expect(minFrame.hoverHint).toBe("release to restore");
    expect(minFrame.targetFrame).toBeNull();
  });

  it("emits grabRing in idle and selecting phases while grabProgress > 0 and clears it on grabbing or zero", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, SAMPLE_WINDOWS);

    // idle with grabProgress = 0 -> no grabRing
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "idle", grabProgress: 0, hand: { x: 0.3, y: 0.4, z: 0 } }),
      200,
    );
    expect(computeWindowHudRenderFrame(state, 200).grabRing).toBeNull();

    // idle with grabProgress > 0 -> cyan GRAB ring at hand position (clamped 0..1)
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({ phase: "idle", grabProgress: 0.45, hand: { x: 0.3, y: 0.4, z: 0 } }),
      250,
    );
    const idleGrabFrame = computeWindowHudRenderFrame(state, 250);
    expect(idleGrabFrame.grabRing).toEqual({
      progress: 0.45,
      anchor: { x: 0.3, y: 0.4, z: 0 },
      label: "GRAB",
    });

    // selecting with grabProgress > 1 -> clamped to 1, switcher still present
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "selecting",
        selectedIndex: 1,
        windowCount: SAMPLE_WINDOWS.length,
        grabProgress: 1.4,
        hand: { x: 0.6, y: 0.5, z: 0 },
      }),
      300,
    );
    const selGrabFrame = computeWindowHudRenderFrame(state, 300);
    expect(selGrabFrame.grabRing).toEqual({
      progress: 1,
      anchor: { x: 0.6, y: 0.5, z: 0 },
      label: "GRAB",
    });
    expect(selGrabFrame.switcher).not.toBeNull();
    expect(selGrabFrame.switcher?.selectedIndex).toBe(1);

    // entering grabbing -> grabRing disappears immediately even if grabProgress was non-zero
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "grabbing",
        selectedIndex: 1,
        grabProgress: 0.9,
        hand: { x: 0.6, y: 0.5, z: 0 },
      }),
      350,
    );
    expect(computeWindowHudRenderFrame(state, 350).grabRing).toBeNull();

    // lost tracking in selecting -> no grabRing
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "selecting",
        tracking: "lost",
        grabProgress: 0.5,
        hand: { x: 0.6, y: 0.5, z: 0 },
      }),
      400,
    );
    expect(computeWindowHudRenderFrame(state, 400).grabRing).toBeNull();
  });

  it("shows modeSwitchRing in every active mode (including normal/cursor) and fades 200ms after progress returns to 0", () => {
    let state = createInitialWindowHudState();
    state = reduceAppModeEvent(state, { mode: "normal" }, 100);

    state = reduceModeSwitchEvent(
      state,
      { progress: 0.6, hand: { x: 0.25, y: 0.75 }, next: "window", fired: false },
      200,
    );
    const activeFrame = computeWindowHudRenderFrame(state, 200);
    expect(activeFrame.isIdleClean).toBe(false);
    expect(activeFrame.modeSwitchRing).toEqual({
      progress: 0.6,
      anchor: { x: 0.25, y: 0.75, z: 0 },
      label: "SWITCH -> WINDOW",
      alpha: 1,
    });

    // Cursor & Normal labels
    state = reduceModeSwitchEvent(
      state,
      { progress: 0.8, hand: { x: 0.5, y: 0.5 }, next: "cursor", fired: false },
      250,
    );
    expect(computeWindowHudRenderFrame(state, 250).modeSwitchRing?.label).toBe(
      "SWITCH -> CURSOR",
    );

    state = reduceModeSwitchEvent(
      state,
      { progress: 1, hand: { x: 0.5, y: 0.5 }, next: "normal", fired: true },
      300,
    );
    expect(computeWindowHudRenderFrame(state, 300).modeSwitchRing?.label).toBe(
      "SWITCH -> NORMAL",
    );

    // Progress returns to 0 -> fades over MODE_SWITCH_FADE_MS (200 ms)
    expect(MODE_SWITCH_FADE_MS).toBe(200);
    state = reduceModeSwitchEvent(
      state,
      { progress: 0, hand: null, next: "normal", fired: false },
      350,
    );
    const midFade = computeWindowHudRenderFrame(state, 450);
    expect(midFade.isIdleClean).toBe(false);
    expect(midFade.modeSwitchRing?.alpha).toBeCloseTo(0.5, 2);

    const endFade = computeWindowHudRenderFrame(state, 550);
    expect(endFade.modeSwitchRing).toBeNull();
    expect(endFade.isIdleClean).toBe(true);
  });

  it("toasts appMode changes for 1500ms, skips startup mode, and never shows OFF", () => {
    expect(APP_MODE_TOAST_MS).toBe(1500);
    let state = createInitialWindowHudState();

    // First mode at startup -> no toast
    state = reduceAppModeEvent(state, { mode: "normal" }, 100);
    expect(computeWindowHudRenderFrame(state, 100).appModeToast).toBeNull();
    expect(computeWindowHudRenderFrame(state, 100).isIdleClean).toBe(true);

    // Same mode -> no toast
    state = reduceAppModeEvent(state, { mode: "normal" }, 200);
    expect(computeWindowHudRenderFrame(state, 200).appModeToast).toBeNull();

    // normal -> window -> toasts 'WINDOW MODE' for 1500ms
    state = reduceAppModeEvent(state, { mode: "window" }, 300);
    expect(computeWindowHudRenderFrame(state, 300).appModeToast?.label).toBe("WINDOW MODE");
    expect(computeWindowHudRenderFrame(state, 1799).appModeToast?.label).toBe("WINDOW MODE");
    expect(computeWindowHudRenderFrame(state, 1800).appModeToast).toBeNull();

    // window -> cursor -> toasts 'CURSOR MODE' even when windowMode is false
    state = reduceAppModeEvent(state, { mode: "cursor" }, 2000);
    const cursorFrame = computeWindowHudRenderFrame(state, 2000);
    expect(cursorFrame.windowMode).toBe(false);
    expect(cursorFrame.isIdleClean).toBe(false);
    expect(cursorFrame.appModeToast?.label).toBe("CURSOR MODE");

    // cursor -> off -> never shows 'OFF'
    state = reduceAppModeEvent(state, { mode: "off" }, 2500);
    const offFrame = computeWindowHudRenderFrame(state, 2500);
    expect(offFrame.appModeToast).toBeNull();
    expect(offFrame.isIdleClean).toBe(true);

    // off -> normal -> toasts 'NORMAL MODE'
    state = reduceAppModeEvent(state, { mode: "normal" }, 3000);
    const normalFrame = computeWindowHudRenderFrame(state, 3000);
    expect(normalFrame.isIdleClean).toBe(false);
    expect(normalFrame.appModeToast?.label).toBe("NORMAL MODE");
    expect(computeWindowHudRenderFrame(state, 4500).appModeToast).toBeNull();

    // cursor -> idle -> toasts 'IDLE MODE' for 1500ms
    state = reduceAppModeEvent(state, { mode: "cursor" }, 4600);
    state = reduceAppModeEvent(state, { mode: "idle" }, 4700);
    const idleToastFrame = computeWindowHudRenderFrame(state, 4700);
    expect(idleToastFrame.isIdleClean).toBe(false);
    expect(idleToastFrame.appModeToast?.label).toBe("IDLE MODE");
    expect(computeWindowHudRenderFrame(state, 6199).appModeToast?.label).toBe("IDLE MODE");
    expect(computeWindowHudRenderFrame(state, 6200).appModeToast).toBeNull();
    expect(computeWindowHudRenderFrame(state, 6200).isIdleClean).toBe(true);
  });

  it("skips startup toast when first appMode event is idle", () => {
    let state = createInitialWindowHudState();
    state = reduceAppModeEvent(state, { mode: "idle" }, 100);
    const frame = computeWindowHudRenderFrame(state, 100);
    expect(frame.appModeToast).toBeNull();
    expect(frame.isIdleClean).toBe(true);
  });

  it("draws nothing except modeSwitchRing and appModeToast while appMode is idle", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      makeWindowUpdate({
        phase: "selecting",
        selectedIndex: 0,
        windowCount: 2,
        hand: { x: 0.4, y: 0.5, z: 0 },
      }),
      150,
    );
    state = reduceAppModeEvent(state, { mode: "window" }, 160);
    state = reduceAppModeEvent(state, { mode: "idle" }, 200);
    state = reduceModeSwitchEvent(
      state,
      { progress: 0.6, hand: { x: 0.5, y: 0.5 }, next: "normal", fired: false },
      250,
    );

    const frame = computeWindowHudRenderFrame(state, 250);
    expect(frame.windowMode).toBe(false);
    expect(frame.switcher).toBeNull();
    expect(frame.statusPanel).toBeNull();
    expect(frame.hint).toBeNull();
    expect(frame.modeBadge).toBeNull();
    expect(frame.flashBadge).toBeNull();
    expect(frame.hand).toBeNull();
    expect(frame.cursor).toBeNull();
    expect(frame.modeSwitchRing?.label).toBe("WAKE -> NORMAL");
    expect(frame.appModeToast?.label).toBe("IDLE MODE");
    expect(frame.isIdleClean).toBe(false);

    // Switching to idle shows IDLE while holding sideways thumb in cursor mode
    state = reduceAppModeEvent(state, { mode: "cursor" }, 300);
    state = reduceModeSwitchEvent(
      state,
      { progress: 0.5, hand: { x: 0.5, y: 0.5 }, next: "idle", kind: "idle", fired: false },
      350,
    );
    expect(computeWindowHudRenderFrame(state, 350).modeSwitchRing?.label).toBe(
      "IDLE",
    );
  });

  it("formats modeSwitchRing label per v20 kind and idle wake state and preserves WAKE label across fade", () => {
    let state = createInitialWindowHudState();
    state = reduceAppModeEvent(state, { mode: "window" }, 100);

    // Cycle in active mode -> SWITCH -> <NEXT>
    state = reduceModeSwitchEvent(
      state,
      { progress: 0.4, hand: { x: 0.5, y: 0.5 }, next: "cursor", kind: "cycle", fired: false },
      150,
    );
    expect(computeWindowHudRenderFrame(state, 150).modeSwitchRing?.label).toBe("SWITCH -> CURSOR");

    // Sideways thumb to idle -> IDLE
    state = reduceModeSwitchEvent(
      state,
      { progress: 0.7, hand: { x: 0.5, y: 0.5 }, next: "idle", kind: "idle", fired: false },
      200,
    );
    expect(computeWindowHudRenderFrame(state, 200).modeSwitchRing?.label).toBe("IDLE");

    // Enter idle, then wake with kind: "idle" -> WAKE -> WINDOW
    state = reduceAppModeEvent(state, { mode: "idle" }, 250);
    state = reduceModeSwitchEvent(
      state,
      { progress: 0.5, hand: { x: 0.5, y: 0.5 }, next: "window", kind: "idle", fired: false },
      300,
    );
    expect(computeWindowHudRenderFrame(state, 300).modeSwitchRing?.label).toBe("WAKE -> WINDOW");

    // Wake with kind: "cycle" while in idle -> WAKE -> WINDOW
    state = reduceModeSwitchEvent(
      state,
      { progress: 0.8, hand: { x: 0.5, y: 0.5 }, next: "window", kind: "cycle", fired: false },
      350,
    );
    expect(computeWindowHudRenderFrame(state, 350).modeSwitchRing?.label).toBe("WAKE -> WINDOW");

    // Fires and transitions to window, then fades out -> keeps WAKE -> WINDOW during fade
    state = reduceModeSwitchEvent(
      state,
      { progress: 1, hand: { x: 0.5, y: 0.5 }, next: "window", kind: "cycle", fired: true },
      400,
    );
    state = reduceAppModeEvent(state, { mode: "window" }, 410);
    state = reduceModeSwitchEvent(
      state,
      { progress: 0, hand: null, next: "window", kind: "cycle", fired: false },
      420,
    );
    const fading = computeWindowHudRenderFrame(state, 500);
    expect(fading.modeSwitchRing?.label).toBe("WAKE -> WINDOW");
    expect(fading.modeSwitchRing?.alpha).toBeCloseTo(0.6, 2);
  });
});
