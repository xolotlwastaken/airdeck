import type { Point3, SnapZone } from "../contracts/gestures";
import {
  BAR_X_MAX,
  BAR_X_MIN,
  barCardRect,
  barContainerRect,
} from "./windowBarLayout";
import {
  truncateWindowTitle,
  type SwipeFlashSide,
  type WindowAppModeToastRenderState,
  type WindowBadgeRenderState,
  type WindowConfirmCloseRenderState,
  type WindowDesktopRenderState,
  type WindowGrabRenderState,
  type WindowGrabRingRenderState,
  type WindowHintRenderState,
  type WindowHudRenderFrame,
  type WindowModeBadgeRenderState,
  type WindowModeSwitchRingRenderState,
  type WindowNewWindowDwellState,
  type WindowStatusPanelRenderState,
  type WindowSwitcherRenderState,
  type WindowTargetFrameRenderState,
} from "./windowHudState";

const CYAN_PRIMARY = "#22d3ee";
const CYAN_BRIGHT = "#67e8f9";
const CYAN_GLOW = "rgba(34, 211, 238, 0.72)";
const AMBER_PRIMARY = "#f59e0b";
const AMBER_BRIGHT = "#fcd34d";
const AMBER_GLOW = "rgba(245, 158, 11, 0.75)";
const RED_PRIMARY = "#ef4444";
const RED_BRIGHT = "#fca5a5";
const RED_GLOW = "rgba(239, 68, 68, 0.8)";
const GREEN_BRIGHT = "#4ade80";
const DARK_GLASS = "rgba(5, 16, 28, 0.78)";
const DARK_PLATE = "rgba(6, 18, 32, 0.88)";

const FONT_MONO_10_BOLD = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
const FONT_MONO_11_BOLD = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
const FONT_MONO_12_BOLD = "700 12px ui-monospace, SFMono-Regular, Menlo, monospace";
const FONT_MONO_13_BOLD = "700 13px ui-monospace, SFMono-Regular, Menlo, monospace";
const FONT_SANS_11_MED = "500 11px ui-sans-serif, system-ui, -apple-system, sans-serif";
const FONT_SANS_12_MED = "500 12px ui-sans-serif, system-ui, -apple-system, sans-serif";

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawHandReticle(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  hand: Point3,
  isCoasting: boolean,
): void {
  const px = Math.min(width, Math.max(0, hand.x * width));
  const py = Math.min(height, Math.max(0, hand.y * height));

  ctx.save();
  ctx.fillStyle = "rgba(34, 211, 238, 0.14)";
  ctx.beginPath();
  ctx.arc(px, py, 24, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = CYAN_BRIGHT;
  ctx.lineWidth = 2;
  if (isCoasting) {
    ctx.setLineDash([5, 4]);
  }
  ctx.beginPath();
  ctx.arc(px, py, 14, 0, Math.PI * 2);
  ctx.stroke();

  ctx.setLineDash([]);
  ctx.fillStyle = "#ecfeff";
  ctx.beginPath();
  ctx.arc(px, py, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawHoverHint(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  text: string,
): void {
  ctx.save();
  ctx.font = FONT_SANS_12_MED;
  const textW = ctx.measureText(text).width;
  const pillW = Math.min(width - 32, textW + 28);
  const pillH = 26;
  const pillX = (width - pillW) / 2;
  const pillY = Math.round(height * 0.14) + 12;

  ctx.fillStyle = "rgba(5, 16, 28, 0.55)";
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 8);
  ctx.fill();
  ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = "rgba(203, 213, 225, 0.72)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, width / 2, pillY + pillH / 2 + 0.5);
  ctx.restore();
}

function drawSwipeProgressFill(
  ctx: CanvasRenderingContext2D,
  side: "left" | "right",
  cx: number,
  cy: number,
  boxW: number,
  boxH: number,
  progress: number,
  alpha: number,
): void {
  const t = Math.max(0, Math.min(1, progress));
  const a = Math.max(0, Math.min(1, alpha));
  if (t <= 0 || a <= 0) return;

  const bx = cx - boxW / 2;
  const by = cy - boxH / 2;
  const fillW = Math.max(4, boxW * t);
  const fillX = side === "right" ? bx : bx + boxW - fillW;
  const dir = side === "right" ? 1 : -1;
  const tipX = cx + dir * (2 + 5 * t);
  const tailX = cx - dir * (2 + 4 * t);
  const headH = 4 + 3 * t;

  ctx.save();
  ctx.globalAlpha *= a;

  ctx.strokeStyle = "rgba(34, 211, 238, 0.28)";
  ctx.lineWidth = 1;
  drawRoundedRect(ctx, bx, by, boxW, boxH, 6);
  ctx.stroke();

  ctx.fillStyle = "rgba(34, 211, 238, 0.34)";
  drawRoundedRect(ctx, fillX, by, fillW, boxH, 5);
  ctx.fill();
  ctx.strokeStyle = CYAN_BRIGHT;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.shadowColor = CYAN_GLOW;
  ctx.shadowBlur = 10 * t;
  ctx.strokeStyle = "#ecfeff";
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(tailX, cy);
  ctx.lineTo(tipX, cy);
  ctx.moveTo(tipX - dir * 4, cy - headH);
  ctx.lineTo(tipX, cy);
  ctx.lineTo(tipX - dir * 4, cy + headH);
  ctx.stroke();

  ctx.restore();
}

function drawSwitcherBar(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  switcher: WindowSwitcherRenderState,
): void {
  const count = switcher.items.length;
  if (count === 0) return;

  const container = barContainerRect(width, height);

  ctx.save();
  ctx.save();
  ctx.shadowBlur = 0;
  ctx.fillStyle = DARK_GLASS;
  drawRoundedRect(ctx, container.x, container.y, container.w, container.h, 14);
  ctx.fill();
  ctx.strokeStyle = "rgba(34, 211, 238, 0.32)";
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();

  // Left / right swipe chevrons in container padding (flash 150ms on swipe)
  const leftEdge = BAR_X_MIN * width;
  const rightEdge = BAR_X_MAX * width;
  const chevronY = container.y + container.h / 2;
  const leftCx = (container.x + leftEdge) / 2;
  const rightCx = (rightEdge + container.x + container.w) / 2;
  const canStepLeft = switcher.selectedIndex > 0;
  const canStepRight = switcher.selectedIndex >= 0 && switcher.selectedIndex < count - 1;
  const leftFlash = switcher.flashSide === "left" ? switcher.flashAlpha : 0;
  const rightFlash = switcher.flashSide === "right" ? switcher.flashAlpha : 0;
  const prog = switcher.swipeProgress;

  const drawChevron = (
    side: SwipeFlashSide,
    glyph: "‹" | "›",
    cx: number,
    canStep: boolean,
    flashAlpha: number,
  ) => {
    if (prog && prog.direction === side) {
      drawSwipeProgressFill(ctx, side, cx, chevronY, 20, 28, prog.progress, prog.alpha);
    }
    ctx.save();
    if (flashAlpha > 0) {
      ctx.fillStyle = `rgba(34, 211, 238, ${(0.28 * flashAlpha).toFixed(3)})`;
      drawRoundedRect(ctx, cx - 10, chevronY - 14, 20, 28, 6);
      ctx.fill();
      ctx.shadowColor = CYAN_GLOW;
      ctx.shadowBlur = 14 * flashAlpha;
      ctx.strokeStyle = CYAN_BRIGHT;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.font =
      flashAlpha > 0
        ? "700 22px ui-sans-serif, system-ui, -apple-system, sans-serif"
        : "700 18px ui-sans-serif, system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle =
      flashAlpha > 0
        ? "#ffffff"
        : canStep
          ? CYAN_BRIGHT
          : "rgba(148, 163, 184, 0.35)";
    ctx.fillText(glyph, cx, chevronY);
    ctx.restore();
  };

  drawChevron("left", "‹", leftCx, canStepLeft, leftFlash);
  drawChevron("right", "›", rightCx, canStepRight, rightFlash);

  for (let i = 0; i < count; i++) {
    if (i === switcher.selectedIndex) continue;
    const item = switcher.items[i];
    const card = barCardRect(i, count, width, height);

    const isMinimized = item.minimized;
    if (isMinimized) {
      ctx.save();
      ctx.globalAlpha *= 0.58;
    }

    ctx.fillStyle = isMinimized
      ? "rgba(15, 23, 42, 0.52)"
      : "rgba(15, 23, 42, 0.68)";
    drawRoundedRect(ctx, card.x, card.y, card.w, card.h, 10);
    ctx.fill();

    ctx.strokeStyle = isMinimized
      ? "rgba(148, 163, 184, 0.18)"
      : "rgba(148, 163, 184, 0.24)";
    ctx.lineWidth = 1.25;
    ctx.stroke();

    const isCurrent = !isMinimized && i === 0;
    const appMaxW = Math.max(
      20,
      card.w - (isMinimized ? 84 : isCurrent ? 74 : 20),
    );
    // App name
    ctx.font = FONT_MONO_12_BOLD;
    ctx.fillStyle = isMinimized ? "#94a3b8" : "#e2e8f0";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(item.app.slice(0, 18), card.x + 10, card.y + card.h * 0.34, appMaxW);

    if (isMinimized) {
      ctx.font = FONT_MONO_10_BOLD;
      ctx.fillStyle = "#94a3b8";
      ctx.textAlign = "right";
      const tagX = card.x + card.w - 10;
      const tagY = card.y + card.h * 0.34;
      ctx.fillText("MINIMISED", tagX, tagY);
      const tagW = ctx.measureText("MINIMISED").width;
      ctx.fillText("↓", tagX - tagW - 4, tagY);
    } else if (isCurrent) {
      ctx.font = FONT_MONO_10_BOLD;
      ctx.fillStyle = CYAN_BRIGHT;
      ctx.textAlign = "right";
      ctx.fillText("CURRENT", card.x + card.w - 10, card.y + card.h * 0.34);
    }

    // Truncated title
    ctx.font = FONT_SANS_11_MED;
    ctx.fillStyle = isMinimized
      ? "rgba(148, 163, 184, 0.72)"
      : "rgba(203, 213, 225, 0.8)";
    ctx.textAlign = "left";
    ctx.fillText(item.title, card.x + 10, card.y + card.h * 0.68, Math.max(20, card.w - 20));

    if (isMinimized) {
      ctx.restore();
    }
  }

  // Draw selected card last, scaled 1.12x and brightly filled (no dwell ring in v6)
  const selIdx = switcher.selectedIndex;
  const selItem = selIdx >= 0 ? switcher.items[selIdx] : undefined;
  if (selItem) {
    const base = barCardRect(selIdx, count, width, height);
    const scale = 1.12;
    const sw = base.w * scale;
    const sh = base.h * scale;
    const sx = base.x - (sw - base.w) / 2;
    const sy = base.y - (sh - base.h) / 2;

    const isSelMinimized = selItem.minimized;
    if (isSelMinimized) {
      ctx.save();
      ctx.globalAlpha *= 0.78;
    }

    ctx.save();
    ctx.shadowColor = CYAN_GLOW;
    ctx.shadowBlur = isSelMinimized ? 8 : 14;
    ctx.fillStyle = isSelMinimized
      ? "rgba(15, 23, 42, 0.72)"
      : "rgba(8, 145, 178, 0.62)";
    drawRoundedRect(ctx, sx, sy, sw, sh, 11);
    ctx.fill();

    ctx.strokeStyle = CYAN_BRIGHT;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    const isCurrent = !isSelMinimized && selIdx === 0;
    const textMaxW = Math.max(
      20,
      sw - (isSelMinimized ? 88 : isCurrent ? 78 : 24),
    );
    ctx.font = FONT_MONO_13_BOLD;
    ctx.fillStyle = isSelMinimized ? "#cbd5e1" : "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(selItem.app.slice(0, 18), sx + 12, sy + sh * 0.34, textMaxW);

    if (isSelMinimized) {
      ctx.font = FONT_MONO_10_BOLD;
      ctx.fillStyle = "#cbd5e1";
      ctx.textAlign = "right";
      const tagX = sx + sw - 12;
      const tagY = sy + sh * 0.34;
      ctx.fillText("MINIMISED", tagX, tagY);
      const tagW = ctx.measureText("MINIMISED").width;
      ctx.fillText("↓", tagX - tagW - 4, tagY);
    } else if (isCurrent) {
      ctx.font = FONT_MONO_10_BOLD;
      ctx.fillStyle = CYAN_BRIGHT;
      ctx.textAlign = "right";
      ctx.fillText("CURRENT", sx + sw - 12, sy + sh * 0.34);
    }

    ctx.font = FONT_SANS_12_MED;
    ctx.fillStyle = isSelMinimized ? "#cbd5e1" : "#ecfeff";
    ctx.textAlign = "left";
    ctx.fillText(selItem.title, sx + 12, sy + sh * 0.68, Math.max(20, sw - 24));

    if (isSelMinimized) {
      ctx.restore();
    }
  }

  ctx.restore();
}

const MENU_BAR_TOP_FRACTION = 0.03;

const SNAP_GRID_CELLS: ReadonlyArray<{
  row: number;
  col: number;
  zone: SnapZone | null;
}> = [
  { row: 0, col: 0, zone: "top-left" },
  { row: 0, col: 1, zone: "top" },
  { row: 0, col: 2, zone: "top-right" },
  { row: 1, col: 0, zone: "left" },
  { row: 1, col: 1, zone: "maximize" },
  { row: 1, col: 2, zone: "right" },
  { row: 2, col: 0, zone: "bottom-left" },
  { row: 2, col: 1, zone: "bottom" },
  { row: 2, col: 2, zone: "bottom-right" },
];

export function getSnapZoneRect(
  snapZone: SnapZone,
  width: number,
  height: number,
): { x: number; y: number; w: number; h: number; label: string } {
  const topY = height * MENU_BAR_TOP_FRACTION;
  const visH = height - topY;
  switch (snapZone) {
    case "top-left":
      return { x: 0, y: topY, w: width * 0.5, h: visH * 0.5, label: "TOP LEFT" };
    case "top":
      return { x: 0, y: topY, w: width, h: visH * 0.5, label: "TOP" };
    case "top-right":
      return { x: width * 0.5, y: topY, w: width * 0.5, h: visH * 0.5, label: "TOP RIGHT" };
    case "left":
      return { x: 0, y: topY, w: width * 0.5, h: visH, label: "LEFT" };
    case "right":
      return { x: width * 0.5, y: topY, w: width * 0.5, h: visH, label: "RIGHT" };
    case "bottom-left":
      return { x: 0, y: topY + visH * 0.5, w: width * 0.5, h: visH * 0.5, label: "BOTTOM LEFT" };
    case "bottom":
      return { x: 0, y: topY + visH * 0.5, w: width, h: visH * 0.5, label: "BOTTOM" };
    case "bottom-right":
      return { x: width * 0.5, y: topY + visH * 0.5, w: width * 0.5, h: visH * 0.5, label: "BOTTOM RIGHT" };
    case "maximize":
      return { x: 0, y: topY, w: width, h: visH, label: "MAXIMIZE" };
    case "center":
      return {
        x: width * 0.2,
        y: topY + visH * 0.16,
        w: width * 0.6,
        h: visH * 0.68,
        label: "CENTER",
      };
  }
}

function drawGrabOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  grab: WindowGrabRenderState,
  hasTargetFrame: boolean,
): void {
  ctx.save();

  // Translucent preview rectangle of the resulting window geometry
  if (grab.snapZone) {
    const zone = getSnapZoneRect(grab.snapZone, width, height);
    ctx.save();
    ctx.fillStyle = "rgba(34, 211, 238, 0.14)";
    drawRoundedRect(ctx, zone.x, zone.y, zone.w, zone.h, 12);
    ctx.fill();

    ctx.shadowColor = CYAN_GLOW;
    ctx.shadowBlur = 16;
    ctx.strokeStyle = CYAN_PRIMARY;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.font = FONT_MONO_12_BOLD;
    ctx.fillStyle = CYAN_BRIGHT;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(zone.label, zone.x + zone.w / 2, zone.y + 28);
    ctx.restore();
  }

  // Faint 3x3 snap grid over the visible screen area, active cell highlighted
  const topY = height * MENU_BAR_TOP_FRACTION;
  const visH = height - topY;
  const cellW = width / 3;
  const cellH = visH / 3;

  for (const cell of SNAP_GRID_CELLS) {
    const cx = cell.col * cellW;
    const cy = topY + cell.row * cellH;
    const isActive = grab.snapZone === cell.zone;
    const isCenter = cell.row === 1 && cell.col === 1;

    ctx.save();
    ctx.fillStyle = isActive
      ? "rgba(34, 211, 238, 0.12)"
      : "rgba(15, 23, 42, 0.06)";
    drawRoundedRect(ctx, cx + 4, cy + 4, cellW - 8, cellH - 8, 8);
    ctx.fill();

    ctx.strokeStyle = isActive
      ? "rgba(103, 232, 249, 0.65)"
      : "rgba(148, 163, 184, 0.18)";
    ctx.lineWidth = isActive ? 2 : 1;
    ctx.stroke();

    if (isCenter) {
      ctx.font = FONT_MONO_11_BOLD;
      ctx.fillStyle = isActive ? CYAN_BRIGHT : "rgba(203, 213, 225, 0.55)";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("maximize", cx + cellW / 2, cy + cellH / 2);
    }
    ctx.restore();
  }

  // Fallback ghost outline only when real window bounds are unavailable
  if (!hasTargetFrame) {
    const ghostW = Math.min(540, width * 0.42);
    const ghostH = Math.min(360, height * 0.45);
    const gx = Math.min(
      width - ghostW - 16,
      Math.max(16, (width - ghostW) / 2 + grab.dragDx * width),
    );
    const gy = Math.min(
      height - ghostH - 16,
      Math.max(16, (height - ghostH) / 2 + grab.dragDy * height),
    );

    ctx.fillStyle = "rgba(34, 211, 238, 0.08)";
    drawRoundedRect(ctx, gx, gy, ghostW, ghostH, 14);
    ctx.fill();

    ctx.save();
    ctx.strokeStyle = CYAN_BRIGHT;
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 6]);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = "rgba(34, 211, 238, 0.22)";
    drawRoundedRect(ctx, gx + 12, gy + 12, ghostW - 24, 18, 6);
    ctx.fill();
  }

  ctx.restore();
}

function drawTargetWindowFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  target: WindowTargetFrameRenderState,
): void {
  const rx = target.bounds.x * width;
  const ry = target.bounds.y * height;
  const rw = Math.max(48, target.bounds.w * width);
  const rh = Math.max(48, target.bounds.h * height);
  const bracketLen = Math.min(28, rw * 0.22, rh * 0.22);

  ctx.save();

  // Subtle fill inside the highlighted/dragged window rect
  ctx.fillStyle = target.isDragging
    ? "rgba(34, 211, 238, 0.1)"
    : "rgba(34, 211, 238, 0.06)";
  drawRoundedRect(ctx, rx, ry, rw, rh, 10);
  ctx.fill();

  // Outer glow border
  ctx.save();
  ctx.shadowColor = CYAN_GLOW;
  ctx.shadowBlur = 16;
  ctx.strokeStyle = CYAN_PRIMARY;
  ctx.lineWidth = target.isDragging ? 2.5 : 2;
  if (target.isDragging) {
    ctx.setLineDash([10, 6]);
  }
  ctx.stroke();
  ctx.restore();

  // Crisp corner brackets
  ctx.strokeStyle = CYAN_BRIGHT;
  ctx.lineWidth = 3.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  // Top-left
  ctx.moveTo(rx, ry + bracketLen);
  ctx.lineTo(rx, ry);
  ctx.lineTo(rx + bracketLen, ry);
  // Top-right
  ctx.moveTo(rx + rw - bracketLen, ry);
  ctx.lineTo(rx + rw, ry);
  ctx.lineTo(rx + rw, ry + bracketLen);
  // Bottom-right
  ctx.moveTo(rx + rw, ry + rh - bracketLen);
  ctx.lineTo(rx + rw, ry + rh);
  ctx.lineTo(rx + rw - bracketLen, ry + rh);
  // Bottom-left
  ctx.moveTo(rx + bracketLen, ry + rh);
  ctx.lineTo(rx, ry + rh);
  ctx.lineTo(rx, ry + rh - bracketLen);
  ctx.stroke();

  // Name tag pill
  const shortTitle = truncateWindowTitle(target.title, 26);
  const label = shortTitle ? `${target.app} — ${shortTitle}` : target.app;
  ctx.font = FONT_MONO_12_BOLD;
  const textW = ctx.measureText(label).width;
  const tagW = Math.min(rw, Math.max(120, textW + 24));
  const tagH = 26;
  const tagX = Math.max(8, Math.min(width - tagW - 8, rx + 8));
  const tagY = ry >= 34 ? ry - tagH - 6 : ry + 8;

  ctx.fillStyle = DARK_PLATE;
  drawRoundedRect(ctx, tagX, tagY, tagW, tagH, 7);
  ctx.fill();
  ctx.strokeStyle = CYAN_BRIGHT;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = "#ecfeff";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(label, tagX + 12, tagY + tagH / 2 + 0.5, tagW - 24);

  ctx.restore();
}

function drawConfirmCloseRing(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  confirmClose: WindowConfirmCloseRenderState,
): void {
  const cx = Math.min(width - 96, Math.max(96, confirmClose.anchor.x * width));
  const cy = Math.min(height - 96, Math.max(96, confirmClose.anchor.y * height));
  const radius = 64;

  ctx.save();

  ctx.fillStyle = "rgba(239, 68, 68, 0.14)";
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.35, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = DARK_PLATE;
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 8, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(248, 113, 113, 0.25)";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + confirmClose.progress * Math.PI * 2;
  ctx.save();
  ctx.shadowColor = RED_GLOW;
  ctx.shadowBlur = 18;
  ctx.strokeStyle = RED_PRIMARY;
  ctx.lineWidth = 6.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, startAngle, endAngle);
  ctx.stroke();
  ctx.restore();

  // X icon inside ring
  ctx.strokeStyle = RED_BRIGHT;
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - 14, cy - 14);
  ctx.lineTo(cx + 14, cy + 14);
  ctx.moveTo(cx + 14, cy - 14);
  ctx.lineTo(cx - 14, cy + 14);
  ctx.stroke();

  // Labels below ring
  ctx.font = "700 13px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = RED_BRIGHT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(confirmClose.label, cx, cy + radius + 24);

  ctx.font = "500 11px ui-sans-serif, system-ui, -apple-system, sans-serif";
  ctx.fillStyle = "rgba(248, 250, 252, 0.85)";
  ctx.fillText(confirmClose.sublabel, cx, cy + radius + 44);

  ctx.restore();
}

function drawDesktopPill(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  desktop: WindowDesktopRenderState,
): void {
  const pillW = 248;
  const pillH = 54;
  const px = (width - pillW) / 2;
  const py = (height - pillH) / 2;
  const cy = py + pillH / 2;

  ctx.save();
  ctx.fillStyle = DARK_GLASS;
  drawRoundedRect(ctx, px, py, pillW, pillH, 14);
  ctx.fill();
  ctx.strokeStyle = "rgba(34, 211, 238, 0.42)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const leftFlash = desktop.flashSide === "left" ? desktop.flashAlpha : 0;
  const rightFlash = desktop.flashSide === "right" ? desktop.flashAlpha : 0;
  const prog = desktop.swipeProgress;

  const drawDesktopChevron = (
    side: SwipeFlashSide,
    glyph: "‹" | "›",
    cx: number,
    flashAlpha: number,
  ) => {
    if (prog && prog.direction === side) {
      drawSwipeProgressFill(ctx, side, cx, cy, 28, 30, prog.progress, prog.alpha);
    }
    ctx.save();
    if (flashAlpha > 0) {
      ctx.fillStyle = `rgba(34, 211, 238, ${(0.28 * flashAlpha).toFixed(3)})`;
      drawRoundedRect(ctx, cx - 14, cy - 15, 28, 30, 7);
      ctx.fill();
      ctx.shadowColor = CYAN_GLOW;
      ctx.shadowBlur = 14 * flashAlpha;
      ctx.strokeStyle = CYAN_BRIGHT;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.font =
      flashAlpha > 0
        ? "700 22px ui-sans-serif, system-ui, -apple-system, sans-serif"
        : "700 18px ui-sans-serif, system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = flashAlpha > 0 ? "#ffffff" : CYAN_BRIGHT;
    ctx.fillText(glyph, cx, cy);
    ctx.restore();
  };

  drawDesktopChevron("left", "‹", px + 34, leftFlash);
  drawDesktopChevron("right", "›", px + pillW - 34, rightFlash);

  ctx.font = FONT_MONO_13_BOLD;
  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(desktop.label, width / 2, cy + 0.5);

  ctx.restore();
}

export interface ProgressRingAccent {
  primary: string;
  bright: string;
  glow: string;
}

export function drawCyanProgressRing(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  anchor: Point3,
  progress: number,
  label: string,
  drawCenter: (cx: number, cy: number) => void,
  accent?: ProgressRingAccent,
): void {
  const primary = accent?.primary ?? CYAN_PRIMARY;
  const bright = accent?.bright ?? CYAN_BRIGHT;
  const glow = accent?.glow ?? CYAN_GLOW;
  const cx = Math.min(width - 80, Math.max(80, anchor.x * width));
  const cy = Math.min(height - 80, Math.max(80, anchor.y * height));
  const radius = 46;

  ctx.save();
  ctx.fillStyle = DARK_PLATE;
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 7, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + progress * Math.PI * 2;
  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 16;
  ctx.strokeStyle = primary;
  ctx.lineWidth = 5.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, startAngle, endAngle);
  ctx.stroke();
  ctx.restore();

  drawCenter(cx, cy);

  ctx.font = FONT_MONO_11_BOLD;
  ctx.fillStyle = bright;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, cx, cy + radius + 22);

  ctx.restore();
}

function drawNewWindowDwell(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dwell: WindowNewWindowDwellState,
): void {
  drawCyanProgressRing(
    ctx,
    width,
    height,
    dwell.anchor,
    dwell.progress,
    dwell.label,
    (cx, cy) => {
      // Plus icon
      ctx.strokeStyle = CYAN_BRIGHT;
      ctx.lineWidth = 2.8;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx - 12, cy);
      ctx.lineTo(cx + 12, cy);
      ctx.moveTo(cx, cy - 12);
      ctx.lineTo(cx, cy + 12);
      ctx.stroke();
    },
  );
}

function drawGrabConfirmRing(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  grabRing: WindowGrabRingRenderState,
): void {
  drawCyanProgressRing(
    ctx,
    width,
    height,
    grabRing.anchor,
    grabRing.progress,
    grabRing.label,
    (cx, cy) => {
      ctx.fillStyle = CYAN_BRIGHT;
      ctx.beginPath();
      ctx.arc(cx, cy, 3, 0, Math.PI * 2);
      ctx.fill();
    },
  );
}

function drawModeSwitchRing(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  ring: WindowModeSwitchRingRenderState,
): void {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, ring.alpha));
  drawCyanProgressRing(
    ctx,
    width,
    height,
    ring.anchor,
    ring.progress,
    ring.label,
    (cx, cy) => {
      ctx.strokeStyle = CYAN_BRIGHT;
      ctx.lineWidth = 2.4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(cx, cy, 11, -Math.PI * 0.75, Math.PI * 0.25);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, 11, Math.PI * 0.25, Math.PI * 1.25);
      ctx.stroke();
    },
  );
  ctx.restore();
}

function drawWindowFlashBadge(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  badge: WindowBadgeRenderState,
): void {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, badge.alpha));

  const cx = width / 2;
  const cy = height * 0.22 - badge.progress * 12;

  ctx.font = "700 14px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textWidth = ctx.measureText(badge.label).width;
  const pillW = Math.max(168, textWidth + 44);
  const pillH = 38;
  const pillX = cx - pillW / 2;
  const pillY = cy - pillH / 2;

  ctx.save();
  ctx.shadowColor = CYAN_GLOW;
  ctx.shadowBlur = 18;
  ctx.fillStyle = DARK_PLATE;
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 10);
  ctx.fill();
  ctx.strokeStyle = CYAN_PRIMARY;
  ctx.lineWidth = 1.75;
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(badge.label, cx, cy + 0.5);

  ctx.restore();
}

function drawWindowModeBadge(
  ctx: CanvasRenderingContext2D,
  width: number,
  badge: WindowModeBadgeRenderState,
): void {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, badge.alpha));

  ctx.font = "700 12px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textWidth = ctx.measureText(badge.label).width;
  const pillW = Math.max(196, textWidth + 44);
  const pillH = 34;
  const pillX = width / 2 - pillW / 2;
  const pillY = 36;
  const accent = badge.windowMode ? CYAN_PRIMARY : AMBER_PRIMARY;
  const glow = badge.windowMode ? CYAN_GLOW : AMBER_GLOW;

  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 16;
  ctx.fillStyle = DARK_PLATE;
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 9);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = badge.windowMode ? CYAN_BRIGHT : AMBER_BRIGHT;
  ctx.beginPath();
  ctx.arc(pillX + 16, pillY + pillH / 2, 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(badge.label, width / 2 + 6, pillY + pillH / 2 + 0.5);

  ctx.restore();
}

function drawAppModeToast(
  ctx: CanvasRenderingContext2D,
  width: number,
  toast: WindowAppModeToastRenderState,
): void {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, toast.alpha));

  ctx.font = "700 12px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textWidth = ctx.measureText(toast.label).width;
  const pillW = Math.max(180, textWidth + 48);
  const pillH = 34;
  const pillX = width / 2 - pillW / 2;
  const pillY = 36;
  const accent =
    toast.mode === "normal"
      ? GREEN_BRIGHT
      : toast.mode === "idle"
        ? AMBER_PRIMARY
        : CYAN_PRIMARY;
  const glow =
    toast.mode === "normal"
      ? "rgba(74, 222, 128, 0.55)"
      : toast.mode === "idle"
        ? AMBER_GLOW
        : CYAN_GLOW;

  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 16;
  ctx.fillStyle = DARK_PLATE;
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 9);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle =
    toast.mode === "normal"
      ? GREEN_BRIGHT
      : toast.mode === "idle"
        ? AMBER_BRIGHT
        : CYAN_BRIGHT;
  ctx.beginPath();
  ctx.arc(pillX + 16, pillY + pillH / 2, 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(toast.label, width / 2 + 6, pillY + pillH / 2 + 0.5);

  ctx.restore();
}

function drawStatusPanel(
  ctx: CanvasRenderingContext2D,
  width: number,
  panel: WindowStatusPanelRenderState,
): void {
  const panelW = 264;
  const panelH = panel.noWindowsWarning ? 136 : 92;
  const margin = 16;
  const px = Math.max(margin, width - panelW - margin);
  const py = margin;

  ctx.save();
  ctx.fillStyle = DARK_PLATE;
  drawRoundedRect(ctx, px, py, panelW, panelH, 12);
  ctx.fill();
  ctx.strokeStyle = panel.noWindowsWarning
    ? "rgba(245, 158, 11, 0.7)"
    : "rgba(34, 211, 238, 0.38)";
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // Header: mode + tracking pill
  ctx.font = FONT_MONO_11_BOLD;
  ctx.fillStyle = CYAN_BRIGHT;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(panel.modeLabel, px + 14, py + 20);

  const trackColor =
    panel.trackingState === "live"
      ? GREEN_BRIGHT
      : panel.trackingState === "coasting"
        ? AMBER_BRIGHT
        : RED_BRIGHT;
  ctx.font = FONT_MONO_10_BOLD;
  ctx.fillStyle = trackColor;
  ctx.textAlign = "right";
  ctx.fillText(panel.trackingLabel, px + panelW - 14, py + 20);

  // Phase & Windows count
  ctx.font = FONT_MONO_11_BOLD;
  ctx.fillStyle = "#e2e8f0";
  ctx.textAlign = "left";
  ctx.fillText(`PHASE: ${panel.phase.toUpperCase()}`, px + 14, py + 44);

  ctx.textAlign = "right";
  ctx.fillStyle = panel.windowCount === 0 ? AMBER_BRIGHT : "#cbd5e1";
  ctx.fillText(`WIN: ${panel.windowCount}`, px + panelW - 14, py + 44);

  // Perf stats line
  const perfText =
    panel.fps !== null
      ? `${panel.fps} FPS · ${panel.inferMs ?? 0}ms · ${panel.delegate ?? "CPU"}`
      : "PERF: waiting…";
  ctx.font = FONT_SANS_11_MED;
  ctx.fillStyle = "rgba(148, 163, 184, 0.95)";
  ctx.textAlign = "left";
  ctx.fillText(perfText, px + 14, py + 68);

  // Prominent warning when windowCount == 0 after a refresh
  if (panel.noWindowsWarning) {
    const warnX = px + 10;
    const warnY = py + 84;
    const warnW = panelW - 20;
    const warnH = 42;
    ctx.fillStyle = "rgba(239, 68, 68, 0.2)";
    drawRoundedRect(ctx, warnX, warnY, warnW, warnH, 8);
    ctx.fill();
    ctx.strokeStyle = RED_PRIMARY;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = FONT_MONO_10_BOLD;
    ctx.fillStyle = RED_BRIGHT;
    ctx.textAlign = "center";
    ctx.fillText("NO WINDOWS FOUND - check", px + panelW / 2, warnY + 14);
    ctx.fillText("Accessibility + Automation permission", px + panelW / 2, warnY + 29);
  }

  ctx.restore();
}

function drawHintBanner(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  hint: WindowHintRenderState,
): void {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, hint.alpha));

  ctx.font = FONT_MONO_12_BOLD;
  const textW = ctx.measureText(hint.text).width;
  const pillW = Math.min(width - 32, textW + 40);
  const pillH = 34;
  const pillX = (width - pillW) / 2;
  const pillY = height - pillH - 28;

  ctx.fillStyle = DARK_PLATE;
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(34, 211, 238, 0.45)";
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.fillStyle = "#ecfeff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(hint.text, width / 2, pillY + pillH / 2 + 0.5, pillW - 24);

  ctx.restore();
}

export function renderWindowHudFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: WindowHudRenderFrame,
): void {
  if (frame.isIdleClean) return;

  const isCoasting = frame.tracking === "coasting";

  ctx.save();
  ctx.globalAlpha = frame.overlayAlpha;

  if (frame.grab) {
    drawGrabOverlay(ctx, width, height, frame.grab, frame.targetFrame !== null);
  }
  if (frame.targetFrame) {
    drawTargetWindowFrame(ctx, width, height, frame.targetFrame);
  }
  if (frame.switcher) {
    drawSwitcherBar(ctx, width, height, frame.switcher);
  }
  if (frame.hoverHint) {
    drawHoverHint(ctx, width, height, frame.hoverHint);
  }
  if (frame.desktop) {
    drawDesktopPill(ctx, width, height, frame.desktop);
  }
  if (frame.confirmClose) {
    drawConfirmCloseRing(ctx, width, height, frame.confirmClose);
  }
  if (frame.newWindowDwell) {
    drawNewWindowDwell(ctx, width, height, frame.newWindowDwell);
  }
  if (frame.grabRing) {
    drawGrabConfirmRing(ctx, width, height, frame.grabRing);
  }


  ctx.restore();

  if (frame.statusPanel) {
    drawStatusPanel(ctx, width, frame.statusPanel);
  }

  if (frame.hint) {
    drawHintBanner(ctx, width, height, frame.hint);
  }

  if (frame.flashBadge) {
    drawWindowFlashBadge(ctx, width, height, frame.flashBadge);
  }

  if (frame.appModeToast) {
    drawAppModeToast(ctx, width, frame.appModeToast);
  } else if (frame.modeBadge) {
    drawWindowModeBadge(ctx, width, frame.modeBadge);
  }

  if (frame.modeSwitchRing) {
    drawModeSwitchRing(ctx, width, height, frame.modeSwitchRing);
  }

  // Draw the hand reticle on top of everything (never in selecting or desktop)
  if (
    frame.phase !== "selecting" &&
    frame.phase !== "desktop" &&
    frame.hand &&
    !frame.confirmClose &&
    !frame.newWindowDwell &&
    !frame.grabRing
  ) {
    ctx.save();
    ctx.globalAlpha = frame.overlayAlpha;
    drawHandReticle(ctx, width, height, frame.hand, isCoasting);
    ctx.restore();
  }
}
