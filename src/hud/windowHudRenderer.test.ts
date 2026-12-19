import { describe, expect, it, vi } from "vitest";
import type { SnapZone } from "../contracts/gestures";
import { getWindowFrameSignature } from "./HudApp";
import { getSnapZoneRect, renderWindowHudFrame } from "./windowHudRenderer";
import {
  DESKTOP_HINT,
  SWIPE_SWITCHER_HINT,
  computeWindowHudRenderFrame,
  createInitialWindowHudState,
  reduceAppModeEvent,
  reduceModeSwitchEvent,
  reduceSwipeProgressEvent,
  reduceWindowCommandEvent,
  reduceWindowListEvent,
  reduceWindowModeEvent,
  reduceWindowUpdateEvent,
  type WindowHudRenderFrame,
} from "./windowHudState";

function createMockCtx() {
  const fillTexts: string[] = [];
  const textEvents: Array<{ text: string; alpha: number }> = [];
  const arcs: Array<{ x: number; y: number; r: number; start: number; end: number }> = [];
  const strokeEvents: Array<{
    strokeStyle: string;
    shadowBlur: number;
    shadowColor: string;
    lastMoveTo: { x: number; y: number } | null;
  }> = [];
  const drawOrder: string[] = [];
  let lastMoveTo: { x: number; y: number } | null = null;

  const stateStack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    shadowColor: string;
    shadowBlur: number;
    globalAlpha: number;
  }> = [];

  const ctx = {
    save: vi.fn(() => {
      stateStack.push({
        fillStyle: String(ctx.fillStyle),
        strokeStyle: String(ctx.strokeStyle),
        lineWidth: ctx.lineWidth,
        shadowColor: String(ctx.shadowColor),
        shadowBlur: ctx.shadowBlur,
        globalAlpha: ctx.globalAlpha,
      });
    }),
    restore: vi.fn(() => {
      const prev = stateStack.pop();
      if (prev) {
        ctx.fillStyle = prev.fillStyle;
        ctx.strokeStyle = prev.strokeStyle;
        ctx.lineWidth = prev.lineWidth;
        ctx.shadowColor = prev.shadowColor;
        ctx.shadowBlur = prev.shadowBlur;
        ctx.globalAlpha = prev.globalAlpha;
      }
    }),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => {
      lastMoveTo = { x, y };
    }),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn((x: number, y: number, r: number, start: number, end: number) => {
      arcs.push({ x, y, r, start, end });
      drawOrder.push(`arc:${Math.round(x)},${Math.round(y)}`);
    }),
    fill: vi.fn(),
    stroke: vi.fn(() => {
      strokeEvents.push({
        strokeStyle: String(ctx.strokeStyle),
        shadowBlur: ctx.shadowBlur,
        shadowColor: String(ctx.shadowColor),
        lastMoveTo,
      });
    }),
    setLineDash: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
    fillText: vi.fn((text: string) => {
      fillTexts.push(text);
      textEvents.push({ text, alpha: ctx.globalAlpha });
      drawOrder.push(`text:${text}`);
    }),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    shadowColor: "",
    shadowBlur: 0,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;

  return { ctx, fillTexts, textEvents, arcs, strokeEvents, drawOrder };
}

function makeSelectingFrame(overrides: {
  selectedIndex: number;
  progress?: number;
  hand?: { x: number; y: number; z: number } | null;
}): WindowHudRenderFrame {
  let state = createInitialWindowHudState();
  state = reduceWindowModeEvent(state, { window: true }, 100);
  state = reduceWindowListEvent(state, [
    {
      id: "1",
      app: "Cursor",
      title: "main.ts",
      frontmost: true,
      bounds: { x: 0.1, y: 0.1, w: 0.4, h: 0.5 },
    },
    {
      id: "2",
      app: "Safari",
      title: "Docs",
      frontmost: false,
      bounds: { x: 0.55, y: 0.15, w: 0.4, h: 0.6 },
    },
  ]);
  state = reduceWindowUpdateEvent(
    state,
    {
      phase: "selecting",
      selectedIndex: overrides.selectedIndex,
      cursor: null,
      windowCount: 2,
      progress: overrides.progress ?? 0,
      dragDx: 0,
      dragDy: 0,
      snapZone: null,
      launcherIndex: 0,
      tileCount: 0,
      hand: overrides.hand === undefined ? { x: 0.5, y: 0.5, z: 0 } : overrides.hand,
      tracking: "live",
      timestamp: 2000,
    },
    2000,
  );
  return computeWindowHudRenderFrame(state, 2000);
}

describe("windowHudRenderer & signature (v6)", () => {
  it("getWindowFrameSignature changes when selectedIndex or chevron flash changes", () => {
    const f1 = makeSelectingFrame({ selectedIndex: 0, progress: 0 });
    const f2 = makeSelectingFrame({ selectedIndex: 1, progress: 0 });
    const f3: WindowHudRenderFrame = {
      ...f2,
      switcher: f2.switcher
        ? { ...f2.switcher, flashSide: "right", flashAlpha: 1 }
        : null,
    };

    expect(getWindowFrameSignature(f1)).not.toBe(getWindowFrameSignature(f2));
    expect(getWindowFrameSignature(f2)).not.toBe(getWindowFrameSignature(f3));
  });

  it("draws no reticle and no dwell progress ring in selecting phase, shows chevrons, CURRENT label on card 0, swipe hint, and target window tag", () => {
    const frame = makeSelectingFrame({
      selectedIndex: 1,
      progress: 0.5,
      hand: { x: 0.5, y: 0.5, z: 0 },
    });
    const { ctx, fillTexts, arcs } = createMockCtx();

    renderWindowHudFrame(ctx, 1000, 800, frame);

    // No reticle and no dwell progress ring in selecting
    expect(arcs.length).toBe(0);
    // Chevrons, CURRENT label on card 0, & swipe hint
    expect(fillTexts).toContain("‹");
    expect(fillTexts).toContain("›");
    expect(fillTexts).toContain("CURRENT");
    expect(fillTexts).toContain(SWIPE_SWITCHER_HINT);
    // Real-window frame tag
    expect(fillTexts).toContain("Safari — Docs");

    // CURRENT label also renders when card 0 is selected
    const frame0 = makeSelectingFrame({ selectedIndex: 0 });
    const ctx0 = createMockCtx();
    renderWindowHudFrame(ctx0.ctx, 1000, 800, frame0);
    expect(ctx0.fillTexts).toContain("CURRENT");
    expect(ctx0.fillTexts).toContain("Cursor — main.ts");
  });

  it("highlights the flashing chevron on the side of the last registered swipe", () => {
    const base = makeSelectingFrame({ selectedIndex: 1 });
    const flashing: WindowHudRenderFrame = {
      ...base,
      switcher: base.switcher
        ? { ...base.switcher, flashSide: "right", flashAlpha: 0.9 }
        : null,
    };
    const { ctx, fillTexts, strokeEvents } = createMockCtx();
    renderWindowHudFrame(ctx, 1000, 800, flashing);
    expect(fillTexts).toContain("›");
    expect(strokeEvents.some((s) => s.shadowBlur > 0)).toBe(true);
  });

  it("draws switcher bar cards within x in [0.15, 0.85] and y in [0.02, 0.12]", () => {
    const frame = makeSelectingFrame({
      selectedIndex: -1,
    });
    const { ctx, strokeEvents } = createMockCtx();

    renderWindowHudFrame(ctx, 1000, 800, frame);

    const cardStrokes = strokeEvents.filter(
      (s) =>
        s.lastMoveTo &&
        Math.abs(s.lastMoveTo.y - 16) < 0.5 &&
        s.strokeStyle === "rgba(148, 163, 184, 0.24)",
    );
    expect(cardStrokes.length).toBe(2);
    expect(cardStrokes[0].lastMoveTo!.x).toBeGreaterThanOrEqual(150);
    expect(cardStrokes[0].lastMoveTo!.x).toBeLessThan(200);
  });

  it("renders desktop phase pill 'DESKTOP' with chevrons, swipe hint, and 300ms chevron flash", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      {
        phase: "desktop",
        selectedIndex: 0,
        cursor: null,
        windowCount: 0,
        progress: 0,
        dragDx: 0,
        dragDy: 0,
        snapZone: null,
        launcherIndex: 0,
        tileCount: 0,
        hand: { x: 0.5, y: 0.5, z: 0 },
        tracking: "live",
        timestamp: 2000,
      },
      2000,
    );
    const baseFrame = computeWindowHudRenderFrame(state, 2000);
    const baseMock = createMockCtx();
    renderWindowHudFrame(baseMock.ctx, 1000, 800, baseFrame);

    expect(baseMock.arcs.length).toBe(0);
    expect(baseMock.fillTexts).toContain("DESKTOP");
    expect(baseMock.fillTexts).toContain("‹");
    expect(baseMock.fillTexts).toContain("›");
    expect(baseMock.fillTexts).toContain(DESKTOP_HINT);

    // Flash right chevron on switch_desktop command
    state = reduceWindowCommandEvent(
      state,
      { type: "switch_desktop", direction: "right" },
      2100,
    );
    const flashFrame = computeWindowHudRenderFrame(state, 2150);
    expect(getWindowFrameSignature(baseFrame)).not.toBe(
      getWindowFrameSignature(flashFrame),
    );
    const flashMock = createMockCtx();
    renderWindowHudFrame(flashMock.ctx, 1000, 800, flashFrame);
    expect(flashMock.strokeEvents.some((s) => s.shadowBlur > 0)).toBe(true);
  });

  it("computes 8 snap zone rects using visible screen area (top 3% reserved for menu bar) and renders 3x3 grid with maximize in centre", () => {
    const W = 1000;
    const H = 1000;
    const topY = 30;
    const visH = 970;

    const expected: Record<
      Exclude<SnapZone, "maximize" | "center">,
      { x: number; y: number; w: number; h: number }
    > = {
      "top-left": { x: 0, y: topY, w: W * 0.5, h: visH * 0.5 },
      top: { x: 0, y: topY, w: W, h: visH * 0.5 },
      "top-right": { x: W * 0.5, y: topY, w: W * 0.5, h: visH * 0.5 },
      left: { x: 0, y: topY, w: W * 0.5, h: visH },
      right: { x: W * 0.5, y: topY, w: W * 0.5, h: visH },
      "bottom-left": { x: 0, y: topY + visH * 0.5, w: W * 0.5, h: visH * 0.5 },
      bottom: { x: 0, y: topY + visH * 0.5, w: W, h: visH * 0.5 },
      "bottom-right": { x: W * 0.5, y: topY + visH * 0.5, w: W * 0.5, h: visH * 0.5 },
    };

    for (const [zone, rect] of Object.entries(expected)) {
      const actual = getSnapZoneRect(zone as SnapZone, W, H);
      expect(actual.x).toBeCloseTo(rect.x, 3);
      expect(actual.y).toBeCloseTo(rect.y, 3);
      expect(actual.w).toBeCloseTo(rect.w, 3);
      expect(actual.h).toBeCloseTo(rect.h, 3);
    }

    // Grabbing with snapZone: null shows 'drop here' in centre cell
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      {
        phase: "grabbing",
        selectedIndex: 0,
        cursor: null,
        windowCount: 1,
        progress: 0,
        dragDx: 0.05,
        dragDy: 0.05,
        snapZone: null,
        launcherIndex: 0,
        tileCount: 0,
        hand: { x: 0.5, y: 0.5, z: 0 },
        tracking: "live",
        timestamp: 2000,
      },
      2000,
    );
    const frameNull = computeWindowHudRenderFrame(state, 2000);
    const mockNull = createMockCtx();
    renderWindowHudFrame(mockNull.ctx, W, H, frameNull);
    expect(mockNull.fillTexts).toContain("maximize");

    // Grabbing with snapZone: "top-left" also renders 'drop here' and snap preview
    state = reduceWindowUpdateEvent(
      state,
      {
        phase: "grabbing",
        selectedIndex: 0,
        cursor: null,
        windowCount: 1,
        progress: 0,
        dragDx: -0.2,
        dragDy: -0.2,
        snapZone: "top-left",
        launcherIndex: 0,
        tileCount: 0,
        hand: { x: 0.1, y: 0.1, z: 0 },
        tracking: "live",
        timestamp: 2100,
      },
      2100,
    );
    const frameTL = computeWindowHudRenderFrame(state, 2100);
    const mockTL = createMockCtx();
    renderWindowHudFrame(mockTL.ctx, W, H, frameTL);
    expect(mockTL.fillTexts).toContain("maximize");
    expect(mockTL.fillTexts).toContain("TOP LEFT");
  });

  it("draws hand reticle on top of everything in grabbing phase", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      {
        phase: "grabbing",
        selectedIndex: 0,
        cursor: null,
        windowCount: 1,
        progress: 0,
        dragDx: 0.1,
        dragDy: 0.1,
        snapZone: null,
        launcherIndex: 0,
        tileCount: 0,
        hand: { x: 0.3, y: 0.4, z: 0 },
        tracking: "live",
        timestamp: 2000,
      },
      2000,
    );
    const frame = computeWindowHudRenderFrame(state, 2000);
    const { ctx, drawOrder } = createMockCtx();

    renderWindowHudFrame(ctx, 1000, 800, frame);

    const lastStatusIdx = drawOrder.reduce(
      (acc, e, idx) => (e.startsWith("text:WINDOW MODE") ? idx : acc),
      -1,
    );
    const lastReticleIdx = drawOrder.lastIndexOf("arc:300,320");
    expect(lastStatusIdx).toBeGreaterThanOrEqual(0);
    expect(lastReticleIdx).toBeGreaterThan(lastStatusIdx);
  });

  it("includes swipeProgress in getWindowFrameSignature and renders growing chevron fill in selecting and desktop", () => {
    const baseSel = makeSelectingFrame({ selectedIndex: 1 });
    const progSel1: WindowHudRenderFrame = {
      ...baseSel,
      switcher: baseSel.switcher
        ? {
            ...baseSel.switcher,
            swipeProgress: { direction: "right", progress: 0.35, alpha: 1 },
          }
        : null,
    };
    const progSel2: WindowHudRenderFrame = {
      ...baseSel,
      switcher: baseSel.switcher
        ? {
            ...baseSel.switcher,
            swipeProgress: { direction: "right", progress: 0.75, alpha: 1 },
          }
        : null,
    };

    expect(getWindowFrameSignature(baseSel)).not.toBe(getWindowFrameSignature(progSel1));
    expect(getWindowFrameSignature(progSel1)).not.toBe(getWindowFrameSignature(progSel2));

    const baseMock = createMockCtx();
    renderWindowHudFrame(baseMock.ctx, 1000, 800, baseSel);
    const progMock = createMockCtx();
    renderWindowHudFrame(progMock.ctx, 1000, 800, progSel2);
    expect(progMock.strokeEvents.length).toBeGreaterThan(baseMock.strokeEvents.length);

    // Desktop phase with swipeProgress
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowUpdateEvent(
      state,
      {
        phase: "desktop",
        selectedIndex: 0,
        cursor: null,
        windowCount: 0,
        progress: 0,
        dragDx: 0,
        dragDy: 0,
        snapZone: null,
        launcherIndex: 0,
        tileCount: 0,
        hand: { x: 0.5, y: 0.5, z: 0 },
        tracking: "live",
        timestamp: 2000,
      },
      2000,
    );
    const desktopBase = computeWindowHudRenderFrame(state, 2000);
    state = reduceSwipeProgressEvent(state, { direction: "left", progress: 0.6 }, 2050);
    const desktopProg = computeWindowHudRenderFrame(state, 2050);

    expect(getWindowFrameSignature(desktopBase)).not.toBe(
      getWindowFrameSignature(desktopProg),
    );
    const dtBaseMock = createMockCtx();
    renderWindowHudFrame(dtBaseMock.ctx, 1000, 800, desktopBase);
    const dtProgMock = createMockCtx();
    renderWindowHudFrame(dtProgMock.ctx, 1000, 800, desktopProg);
    expect(dtProgMock.strokeEvents.length).toBeGreaterThan(dtBaseMock.strokeEvents.length);
  });

  it("renders minimised switcher entries dimmed with MINIMISED tag + dock-arrow glyph, shows 'release to restore' when selected, and renders plain cards without bounds", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, [
      {
        id: "1",
        app: "Cursor",
        title: "main.ts",
        frontmost: true,
        bounds: { x: 0.1, y: 0.1, w: 0.4, h: 0.5 },
        minimized: false,
      },
      {
        id: "2",
        app: "Notes",
        title: "Scratchpad",
        frontmost: false,
        bounds: undefined,
        minimized: true,
      },
    ]);
    state = reduceWindowUpdateEvent(
      state,
      {
        phase: "selecting",
        selectedIndex: 0,
        cursor: null,
        windowCount: 2,
        progress: 0,
        dragDx: 0,
        dragDy: 0,
        snapZone: null,
        launcherIndex: 0,
        tileCount: 0,
        hand: { x: 0.5, y: 0.5, z: 0 },
        tracking: "live",
        timestamp: 2000,
      },
      2000,
    );

    const frameUnselectedMin = computeWindowHudRenderFrame(state, 2000);
    const mock1 = createMockCtx();
    renderWindowHudFrame(mock1.ctx, 1280, 800, frameUnselectedMin);

    expect(mock1.fillTexts).toContain("MINIMISED");
    expect(mock1.fillTexts.some((t) => t === "↓" || t.includes("↓"))).toBe(true);
    const minTagEvent1 = mock1.textEvents.find((e) => e.text === "MINIMISED");
    expect(minTagEvent1).toBeDefined();
    expect(minTagEvent1!.alpha).toBeLessThan(1);

    // Selecting the minimised card changes hint to 'release to restore', does not crash without bounds, and updates signature
    state = reduceWindowUpdateEvent(
      state,
      {
        phase: "selecting",
        selectedIndex: 1,
        cursor: null,
        windowCount: 2,
        progress: 0,
        dragDx: 0,
        dragDy: 0,
        snapZone: null,
        launcherIndex: 0,
        tileCount: 0,
        hand: { x: 0.5, y: 0.5, z: 0 },
        tracking: "live",
        timestamp: 2100,
      },
      2100,
    );
    const frameSelectedMin = computeWindowHudRenderFrame(state, 2100);
    expect(frameSelectedMin.targetFrame).toBeNull();
    expect(getWindowFrameSignature(frameUnselectedMin)).not.toBe(
      getWindowFrameSignature(frameSelectedMin),
    );

    const mock2 = createMockCtx();
    renderWindowHudFrame(mock2.ctx, 1280, 800, frameSelectedMin);
    expect(mock2.fillTexts).toContain("MINIMISED");
    expect(mock2.fillTexts).toContain("release to restore");
    expect(mock2.fillTexts).not.toContain(SWIPE_SWITCHER_HINT);
    const minTagEvent2 = mock2.textEvents.find((e) => e.text === "MINIMISED");
    expect(minTagEvent2).toBeDefined();
    expect(minTagEvent2!.alpha).toBeLessThan(1);
  });

  it("updates signature when only grabProgress changes and renders cyan GRAB ring on top of switcher", () => {
    let state = createInitialWindowHudState();
    state = reduceWindowModeEvent(state, { window: true }, 100);
    state = reduceWindowListEvent(state, [
      {
        id: "1",
        app: "Cursor",
        title: "main.ts",
        frontmost: true,
        bounds: { x: 0.1, y: 0.1, w: 0.5, h: 0.7 },
      },
      {
        id: "2",
        app: "Safari",
        title: "Docs",
        frontmost: false,
        bounds: { x: 0.4, y: 0.1, w: 0.5, h: 0.7 },
      },
    ]);

    const baseUpdate = {
      phase: "selecting" as const,
      selectedIndex: 0,
      cursor: null,
      windowCount: 2,
      progress: 0,
      dragDx: 0,
      dragDy: 0,
      snapZone: null,
      launcherIndex: 0,
      tileCount: 0,
      hand: { x: 0.5, y: 0.5, z: 0 },
      tracking: "live" as const,
      timestamp: 2000,
    };

    state = reduceWindowUpdateEvent(state, { ...baseUpdate, grabProgress: 0.25 }, 2000);
    const frame25 = computeWindowHudRenderFrame(state, 2000);

    state = reduceWindowUpdateEvent(state, { ...baseUpdate, grabProgress: 0.75 }, 2020);
    const frame75 = computeWindowHudRenderFrame(state, 2020);

    expect(getWindowFrameSignature(frame25)).not.toBe(
      getWindowFrameSignature(frame75),
    );

    const { ctx, fillTexts, arcs } = createMockCtx();
    renderWindowHudFrame(ctx, 1000, 800, frame75);

    // Switcher is still rendered and GRAB ring is drawn after it
    const cursorIdx = fillTexts.indexOf("Cursor");
    const grabIdx = fillTexts.indexOf("GRAB");
    expect(cursorIdx).toBeGreaterThanOrEqual(0);
    expect(grabIdx).toBeGreaterThan(cursorIdx);

    // Cyan progress arc proportional to grabProgress (0.75 * 2pi)
    const progressArc = arcs.find(
      (a) => Math.abs(a.end - a.start - 0.75 * Math.PI * 2) < 0.01,
    );
    expect(progressArc).toBeDefined();
    expect(progressArc?.x).toBe(500);
    expect(progressArc?.y).toBe(400);

    // Entering grabbing phase removes GRAB ring immediately
    state = reduceWindowUpdateEvent(
      state,
      { ...baseUpdate, phase: "grabbing", grabProgress: 0.75 },
      2040,
    );
    const grabPhaseFrame = computeWindowHudRenderFrame(state, 2040);
    const mockGrab = createMockCtx();
    renderWindowHudFrame(mockGrab.ctx, 1000, 800, grabPhaseFrame);
    expect(mockGrab.fillTexts).not.toContain("GRAB");
  });

  it("renders modeSwitchRing and appModeToast outside windowMode and includes them in getWindowFrameSignature", () => {
    let state = createInitialWindowHudState();
    state = reduceAppModeEvent(state, { mode: "normal" }, 100);
    state = reduceAppModeEvent(state, { mode: "cursor" }, 200);
    state = reduceModeSwitchEvent(
      state,
      { progress: 0.5, hand: { x: 0.4, y: 0.6 }, next: "normal", fired: false },
      250,
    );

    const frameA = computeWindowHudRenderFrame(state, 250);
    expect(frameA.windowMode).toBe(false);
    expect(frameA.isIdleClean).toBe(false);

    state = reduceModeSwitchEvent(
      state,
      { progress: 0.75, hand: { x: 0.4, y: 0.6 }, next: "normal", fired: false },
      280,
    );
    const frameB = computeWindowHudRenderFrame(state, 280);
    expect(getWindowFrameSignature(frameA)).not.toBe(
      getWindowFrameSignature(frameB),
    );

    const { ctx, fillTexts, arcs } = createMockCtx();
    renderWindowHudFrame(ctx, 1000, 800, frameB);

    expect(fillTexts).toContain("SWITCH -> NORMAL");
    expect(fillTexts).toContain("CURSOR MODE");
    const progressArc = arcs.find(
      (a) => Math.abs(a.end - a.start - 0.75 * Math.PI * 2) < 0.01,
    );
    expect(progressArc).toBeDefined();
    expect(progressArc?.x).toBe(400);
    expect(progressArc?.y).toBe(480);
  });

  it("renders IDLE ring and IDLE MODE toast", () => {
    let state = createInitialWindowHudState();
    state = reduceAppModeEvent(state, { mode: "cursor" }, 100);
    state = reduceAppModeEvent(state, { mode: "idle" }, 200);
    state = reduceModeSwitchEvent(
      state,
      { progress: 0.5, hand: { x: 0.3, y: 0.4 }, next: "idle", kind: "idle", fired: false },
      250,
    );

    const frame = computeWindowHudRenderFrame(state, 250);
    const { ctx, fillTexts } = createMockCtx();
    renderWindowHudFrame(ctx, 1000, 800, frame);

    expect(fillTexts).toContain("IDLE");
    expect(fillTexts).toContain("IDLE MODE");
  });
});
