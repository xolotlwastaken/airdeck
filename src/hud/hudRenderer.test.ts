import { describe, expect, it, vi } from "vitest";
import { getHudFrameSignature } from "./HudApp";
import { createSmoothingState, renderHudFrame } from "./hudRenderer";
import {
  computeHudRenderFrame,
  createInitialHudState,
  reduceModeEvent,
  reducePointerEvent,
} from "./hudState";

function createMockCtx() {
  const fillTexts: string[] = [];
  const strokeEvents: Array<{ strokeStyle: string }> = [];
  const arcs: Array<{ x: number; y: number; r: number; start: number; end: number }> = [];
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
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn((x: number, y: number, r: number, start: number, end: number) => {
      arcs.push({ x, y, r, start, end });
    }),
    fill: vi.fn(),
    stroke: vi.fn(() => {
      strokeEvents.push({ strokeStyle: String(ctx.strokeStyle) });
    }),
    setLineDash: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
    fillText: vi.fn((text: string) => {
      fillTexts.push(text);
    }),
    createRadialGradient: vi.fn(() => ({
      addColorStop: vi.fn(),
    })),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    shadowColor: "",
    shadowBlur: 0,
    globalAlpha: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
  } as unknown as CanvasRenderingContext2D;

  return { ctx, fillTexts, strokeEvents, arcs };
}

describe("hudRenderer pointer windowAction", () => {
  it("draws CLOSE (red) and MAXIMISE (cyan) progress rings at the cursor and updates getHudFrameSignature", () => {
    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 0);

    state = reducePointerEvent(
      state,
      {
        x: 0.5,
        y: 0.5,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: { kind: "close", progress: 0.5 },
        timestamp: 1000,
      },
      1000,
    );
    const closeFrame = computeHudRenderFrame(state, 1000);
    const closeMock = createMockCtx();
    renderHudFrame(closeMock.ctx, 1280, 800, closeFrame, createSmoothingState(), 1000);

    expect(closeMock.fillTexts).toContain("CLOSE");
    expect(closeMock.strokeEvents.some((s) => s.strokeStyle === "#ef4444")).toBe(true);

    state = reducePointerEvent(
      state,
      {
        x: 0.5,
        y: 0.5,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: { kind: "maximize", progress: 0.75 },
        timestamp: 1100,
      },
      1100,
    );
    const maxFrame = computeHudRenderFrame(state, 1100);
    const maxMock = createMockCtx();
    renderHudFrame(maxMock.ctx, 1280, 800, maxFrame, createSmoothingState(), 1100);

    expect(maxMock.fillTexts).toContain("MAXIMISE");
    expect(maxMock.strokeEvents.some((s) => s.strokeStyle === "#22d3ee")).toBe(true);

    expect(getHudFrameSignature(closeFrame)).not.toBe(
      getHudFrameSignature(maxFrame),
    );
  });

  it("renders the 700ms confirmation flash label at the cursor and includes it in getHudFrameSignature", () => {
    let state = createInitialHudState(false);
    state = reduceModeEvent(state, { pointer: true }, 0);
    state = reducePointerEvent(
      state,
      {
        x: 0.45,
        y: 0.55,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: { kind: "minimize", progress: 1 },
        timestamp: 2000,
      },
      2000,
    );
    const activeFrame = computeHudRenderFrame(state, 2000);

    state = reducePointerEvent(
      state,
      {
        x: 0.45,
        y: 0.55,
        phase: "hover",
        pinch: 0,
        active: true,
        windowAction: null,
        timestamp: 2020,
      },
      2020,
    );
    const flashFrame = computeHudRenderFrame(state, 2050);
    const mock = createMockCtx();
    renderHudFrame(mock.ctx, 1280, 800, flashFrame, createSmoothingState(), 2050);

    expect(mock.fillTexts).toContain("MINIMISED");
    expect(getHudFrameSignature(activeFrame)).not.toBe(
      getHudFrameSignature(flashFrame),
    );

    const expiredFrame = computeHudRenderFrame(state, 2720);
    expect(getHudFrameSignature(flashFrame)).not.toBe(
      getHudFrameSignature(expiredFrame),
    );
  });
});
