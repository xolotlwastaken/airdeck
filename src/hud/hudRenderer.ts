import type { GestureType, Landmarks21 } from "../contracts/gestures";
import {
  FINGERTIP_INDICES,
  HAND_CONNECTIONS,
  type HudModeBadgeRenderState,
  type HudPointerRenderState,
  type HudPointerWindowActionFlashRenderState,
  type HudPointerWindowActionRenderState,
  type HudRenderFrame,
} from "./hudState";
import {
  drawCyanProgressRing,
  type ProgressRingAccent,
} from "./windowHudRenderer";

const CYAN_PRIMARY = "#22d3ee";
const CYAN_BRIGHT = "#67e8f9";
const CYAN_GLOW = "rgba(34, 211, 238, 0.72)";
const AMBER_PRIMARY = "#f59e0b";
const AMBER_BRIGHT = "#fcd34d";
const AMBER_GLOW = "rgba(245, 158, 11, 0.75)";
const RED_ACCENT: ProgressRingAccent = {
  primary: "#ef4444",
  bright: "#fca5a5",
  glow: "rgba(239, 68, 68, 0.8)",
};
const DARK_CORE = "rgba(5, 16, 28, 0.74)";
const DARK_PLATE = "rgba(6, 18, 32, 0.84)";

const EDGE_PADDING = 112;

export interface HudSmoothingState {
  x: number;
  y: number;
  progress: number;
  volume: number;
  scrollVelocity: number;
  initialized: boolean;
  pointerTrail: Array<{ x: number; y: number }>;
}

export function createSmoothingState(): HudSmoothingState {
  return {
    x: 0.5,
    y: 0.5,
    progress: 0,
    volume: 0.5,
    scrollVelocity: 0,
    initialized: false,
    pointerTrail: [],
  };
}

function lerp(current: number, target: number, alpha: number): number {
  return current + (target - current) * alpha;
}

function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - (1 - clamped) * (1 - clamped) * (1 - clamped);
}

function isAmberGesture(gesture: GestureType | null): boolean {
  return gesture === "MIC_MUTE";
}

function toScreenCoords(
  normX: number,
  normY: number,
  width: number,
  height: number,
): { cx: number; cy: number } {
  const padX = Math.min(EDGE_PADDING, width * 0.25);
  const padY = Math.min(EDGE_PADDING, height * 0.25);
  const cx = Math.min(width - padX, Math.max(padX, normX * width));
  const cy = Math.min(height - padY, Math.max(padY, normY * height));
  return { cx, cy };
}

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

function drawGestureIcon(
  ctx: CanvasRenderingContext2D,
  gesture: GestureType | null,
  cx: number,
  cy: number,
  size: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const s = size * 0.5;

  switch (gesture) {
    case "OPEN_PALM": {
      // Play triangle + pause bars
      ctx.beginPath();
      ctx.moveTo(-s * 0.68, -s * 0.52);
      ctx.lineTo(-s * 0.04, 0);
      ctx.lineTo(-s * 0.68, s * 0.52);
      ctx.closePath();
      ctx.fill();

      ctx.fillRect(s * 0.14, -s * 0.52, s * 0.2, s * 1.04);
      ctx.fillRect(s * 0.48, -s * 0.52, s * 0.2, s * 1.04);
      break;
    }

    case "SWIPE_RIGHT": {
      for (const offset of [-s * 0.28, s * 0.24]) {
        ctx.beginPath();
        ctx.moveTo(offset - s * 0.24, -s * 0.48);
        ctx.lineTo(offset + s * 0.24, 0);
        ctx.lineTo(offset - s * 0.24, s * 0.48);
        ctx.stroke();
      }
      break;
    }

    case "SWIPE_LEFT": {
      for (const offset of [-s * 0.24, s * 0.28]) {
        ctx.beginPath();
        ctx.moveTo(offset + s * 0.24, -s * 0.48);
        ctx.lineTo(offset - s * 0.24, 0);
        ctx.lineTo(offset + s * 0.24, s * 0.48);
        ctx.stroke();
      }
      break;
    }

    case "MIC_MUTE": {
      // Capsule mic
      drawRoundedRect(ctx, -s * 0.24, -s * 0.66, s * 0.48, s * 0.78, s * 0.24);
      ctx.stroke();

      // Cradle arc
      ctx.beginPath();
      ctx.arc(0, -s * 0.12, s * 0.46, 0.12 * Math.PI, 0.88 * Math.PI);
      ctx.stroke();

      // Stand
      ctx.beginPath();
      ctx.moveTo(0, s * 0.34);
      ctx.lineTo(0, s * 0.66);
      ctx.moveTo(-s * 0.28, s * 0.66);
      ctx.lineTo(s * 0.28, s * 0.66);
      ctx.stroke();

      // Diagonal mute slash
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(-s * 0.68, -s * 0.62);
      ctx.lineTo(s * 0.68, s * 0.62);
      ctx.stroke();
      break;
    }

    case "PINCH_VOLUME": {
      // Speaker cone
      ctx.beginPath();
      ctx.moveTo(-s * 0.62, -s * 0.24);
      ctx.lineTo(-s * 0.26, -s * 0.24);
      ctx.lineTo(s * 0.12, -s * 0.56);
      ctx.lineTo(s * 0.12, s * 0.56);
      ctx.lineTo(-s * 0.26, s * 0.24);
      ctx.lineTo(-s * 0.62, s * 0.24);
      ctx.closePath();
      ctx.fill();

      // Sound waves
      ctx.beginPath();
      ctx.arc(s * 0.18, 0, s * 0.32, -0.35 * Math.PI, 0.35 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(s * 0.18, 0, s * 0.56, -0.38 * Math.PI, 0.38 * Math.PI);
      ctx.stroke();
      break;
    }

    case "PEACE_SCROLL": {
      // Up chevron
      ctx.beginPath();
      ctx.moveTo(-s * 0.38, -s * 0.22);
      ctx.lineTo(0, -s * 0.62);
      ctx.lineTo(s * 0.38, -s * 0.22);
      ctx.stroke();

      // Center line
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.24);
      ctx.lineTo(0, s * 0.24);
      ctx.stroke();

      // Down chevron
      ctx.beginPath();
      ctx.moveTo(-s * 0.38, s * 0.22);
      ctx.lineTo(0, s * 0.62);
      ctx.lineTo(s * 0.38, s * 0.22);
      ctx.stroke();
      break;
    }

    default: {
      // Generic Stark reticle dot
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.3, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
  }

  ctx.restore();
}

function drawDwellingReticle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  progress: number,
  gesture: GestureType | null,
  label: string | undefined,
  now: number,
): void {
  const amber = isAmberGesture(gesture);
  const accent = amber ? AMBER_PRIMARY : CYAN_PRIMARY;
  const bright = amber ? AMBER_BRIGHT : CYAN_BRIGHT;
  const glow = amber ? AMBER_GLOW : CYAN_GLOW;
  const radius = 50;

  ctx.save();

  // Subtle ambient halo
  const halo = ctx.createRadialGradient(cx, cy, radius * 0.3, cx, cy, radius * 1.55);
  halo.addColorStop(0, amber ? "rgba(245, 158, 11, 0.16)" : "rgba(34, 211, 238, 0.16)");
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.55, 0, Math.PI * 2);
  ctx.fill();

  // Translucent dark inner core
  ctx.fillStyle = DARK_CORE;
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 9, 0, Math.PI * 2);
  ctx.fill();

  // Rotating outer Stark calibration dashes
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((now * 0.0012) % (Math.PI * 2));
  ctx.strokeStyle = amber ? "rgba(251, 191, 36, 0.38)" : "rgba(103, 232, 249, 0.38)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([7, 9]);
  ctx.beginPath();
  ctx.arc(0, 0, radius + 11, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 12 precision radial tick marks
  ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
  ctx.lineWidth = 1.25;
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const inner = radius - 6;
    const outer = i % 3 === 0 ? radius + 5 : radius + 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
    ctx.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
    ctx.stroke();
  }

  // Base arc track
  ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  // Glowing dwell progress arc (0 -> 360 deg)
  const clamped = Math.min(1, Math.max(0, progress));
  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + clamped * Math.PI * 2;

  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 16;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 5.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, startAngle, endAngle);
  ctx.stroke();

  // Bright leading tip comet
  if (clamped > 0.01) {
    const tipX = cx + Math.cos(endAngle) * radius;
    const tipY = cy + Math.sin(endAngle) * radius;
    ctx.fillStyle = bright;
    ctx.beginPath();
    ctx.arc(tipX, tipY, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Center icon
  drawGestureIcon(ctx, gesture, cx, cy, 32, bright);

  // Subtle Stark micro-tag beneath ring
  if (label) {
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = amber ? "rgba(253, 224, 71, 0.9)" : "rgba(165, 243, 252, 0.9)";
    ctx.fillText(label, cx, cy + radius + 24);
  }

  ctx.restore();
}

function drawTriggeredPulse(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  gesture: GestureType | null,
  label: string | undefined,
  triggerProgress: number,
  triggerAlpha: number,
): void {
  const amber = isAmberGesture(gesture);
  const accent = amber ? AMBER_PRIMARY : CYAN_PRIMARY;
  const bright = amber ? AMBER_BRIGHT : CYAN_BRIGHT;
  const glow = amber ? AMBER_GLOW : CYAN_GLOW;
  const eased = easeOutCubic(triggerProgress);

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, triggerAlpha));

  // Primary expanding shockwave ring
  const shockRadius = 46 + eased * 68;
  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 22;
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(1.2, 4.5 * (1 - eased));
  ctx.beginPath();
  ctx.arc(cx, cy, shockRadius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Secondary delayed harmonic ring
  const harmonicRadius = 38 + easeOutCubic(Math.min(1, triggerProgress * 1.3)) * 44;
  ctx.strokeStyle = amber ? "rgba(252, 211, 77, 0.55)" : "rgba(103, 232, 249, 0.55)";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(cx, cy, harmonicRadius, 0, Math.PI * 2);
  ctx.stroke();

  // Center core ring + icon
  const coreRadius = 38 + eased * 6;
  ctx.fillStyle = DARK_CORE;
  ctx.beginPath();
  ctx.arc(cx, cy, coreRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 16;
  ctx.strokeStyle = bright;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(cx, cy, coreRadius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  drawGestureIcon(ctx, gesture, cx, cy, 34, bright);

  // Floating Stark HUD action label pill
  const text = label || "TRIGGERED";
  ctx.font = "700 13px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textWidth = ctx.measureText(text).width;
  const pillW = Math.max(108, textWidth + 32);
  const pillH = 30;
  const driftY = -eased * 10;
  const pillX = cx - pillW / 2;
  const pillY = cy + coreRadius + 16 + driftY;

  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 14;
  ctx.fillStyle = DARK_PLATE;
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 8);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, cx, pillY + pillH / 2 + 0.5);

  ctx.restore();
}

function drawVolumeGauge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  volume: number,
  now: number,
): void {
  const clamped = Math.min(1, Math.max(0, volume));
  const pct = Math.round(clamped * 100);
  const radius = 64;
  const startAngle = Math.PI * 0.75; // 135 deg
  const totalSweep = Math.PI * 1.5; // 270 deg
  const endAngle = startAngle + totalSweep;
  const valueAngle = startAngle + clamped * totalSweep;

  ctx.save();

  // Ambient glow
  const halo = ctx.createRadialGradient(cx, cy, radius * 0.35, cx, cy, radius * 1.55);
  halo.addColorStop(0, "rgba(34, 211, 238, 0.16)");
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.55, 0, Math.PI * 2);
  ctx.fill();

  // Inner HUD glass disk
  ctx.fillStyle = DARK_PLATE;
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 11, 0, Math.PI * 2);
  ctx.fill();

  // Rotating fine outer ring
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((now * 0.0007) % (Math.PI * 2));
  ctx.strokeStyle = "rgba(103, 232, 249, 0.28)";
  ctx.lineWidth = 1.25;
  ctx.setLineDash([5, 11]);
  ctx.beginPath();
  ctx.arc(0, 0, radius + 12, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 20 calibrated arc ticks
  const tickCount = 20;
  for (let i = 0; i <= tickCount; i++) {
    const ratio = i / tickCount;
    const angle = startAngle + ratio * totalSweep;
    const active = ratio <= clamped + 0.005;
    ctx.strokeStyle = active
      ? ratio > 0.8
        ? AMBER_PRIMARY
        : CYAN_BRIGHT
      : "rgba(148, 163, 184, 0.25)";
    ctx.lineWidth = i % 5 === 0 ? 2 : 1.2;
    const inner = radius - 8;
    const outer = i % 5 === 0 ? radius + 7 : radius + 4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
    ctx.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
    ctx.stroke();
  }

  // Background 270 deg track
  ctx.strokeStyle = "rgba(148, 163, 184, 0.24)";
  ctx.lineWidth = 7;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, startAngle, endAngle);
  ctx.stroke();

  // Live glowing volume arc
  const strokeColor = clamped > 0.85 ? AMBER_PRIMARY : CYAN_PRIMARY;
  const glowColor = clamped > 0.85 ? AMBER_GLOW : CYAN_GLOW;
  ctx.save();
  ctx.shadowColor = glowColor;
  ctx.shadowBlur = 18;
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 7.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, startAngle, valueAngle);
  ctx.stroke();

  // Leading dot
  const tipX = cx + Math.cos(valueAngle) * radius;
  const tipY = cy + Math.sin(valueAngle) * radius;
  ctx.fillStyle = clamped > 0.85 ? AMBER_BRIGHT : CYAN_BRIGHT;
  ctx.beginPath();
  ctx.arc(tipX, tipY, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Speaker icon top-center inside ring
  drawGestureIcon(ctx, "PINCH_VOLUME", cx, cy - 22, 20, CYAN_BRIGHT);

  // Live percentage readout
  ctx.font = "700 26px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${pct}%`, cx, cy + 7);

  // Bottom micro-label
  ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = "rgba(165, 243, 252, 0.85)";
  ctx.fillText("VOLUME", cx, cy + 31);

  ctx.restore();
}

function drawScrollGauge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  velocity: number,
  now: number,
): void {
  const radius = 52;
  const clamped = Math.min(1, Math.max(-1, velocity));

  ctx.save();
  ctx.fillStyle = DARK_PLATE;
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 8, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(148, 163, 184, 0.24)";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  // Bidirectional velocity arc from 12 o'clock (positive = clockwise/up, negative = counter-clockwise/down)
  const start = -Math.PI / 2;
  const sweep = clamped * Math.PI * 0.85;
  ctx.save();
  ctx.shadowColor = CYAN_GLOW;
  ctx.shadowBlur = 16;
  ctx.strokeStyle = CYAN_PRIMARY;
  ctx.lineWidth = 5.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, start, start + sweep, sweep < 0);
  ctx.stroke();
  ctx.restore();

  // Animated vertical indicator shift
  const bob = Math.sin(now * 0.01) * clamped * 5;
  drawGestureIcon(ctx, "PEACE_SCROLL", cx, cy - 4 + bob, 28, CYAN_BRIGHT);

  ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = "rgba(165, 243, 252, 0.9)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("SCROLL", cx, cy + 26);

  ctx.restore();
}

function drawStarkDebugSkeleton(
  ctx: CanvasRenderingContext2D,
  landmarks: Landmarks21,
  stateLabel: string,
  width: number,
  height: number,
): void {
  const panelW = 248;
  const panelH = 186;
  const margin = 24;
  const x0 = Math.max(12, width - panelW - margin);
  const y0 = Math.max(12, height - panelH - margin);

  ctx.save();

  // Translucent Stark holographic viewport card
  ctx.fillStyle = "rgba(4, 15, 26, 0.62)";
  drawRoundedRect(ctx, x0, y0, panelW, panelH, 10);
  ctx.fill();

  ctx.strokeStyle = "rgba(34, 211, 238, 0.35)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Tactical L-bracket corner accents
  const cornerLen = 14;
  ctx.strokeStyle = CYAN_BRIGHT;
  ctx.lineWidth = 2;
  const corners: Array<[number, number, number, number]> = [
    [x0, y0, 1, 1],
    [x0 + panelW, y0, -1, 1],
    [x0, y0 + panelH, 1, -1],
    [x0 + panelW, y0 + panelH, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * cornerLen, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * cornerLen);
    ctx.stroke();
  }

  // Subtle blueprint grid
  ctx.strokeStyle = "rgba(34, 211, 238, 0.08)";
  ctx.lineWidth = 1;
  for (let gx = x0 + 31; gx < x0 + panelW; gx += 31) {
    ctx.beginPath();
    ctx.moveTo(gx, y0 + 24);
    ctx.lineTo(gx, y0 + panelH - 8);
    ctx.stroke();
  }
  for (let gy = y0 + 48; gy < y0 + panelH; gy += 31) {
    ctx.beginPath();
    ctx.moveTo(x0 + 8, gy);
    ctx.lineTo(x0 + panelW - 8, gy);
    ctx.stroke();
  }

  // Header bar
  ctx.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = "rgba(103, 232, 249, 0.9)";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("STARK OPTICS // 21-PT", x0 + 12, y0 + 14);

  ctx.textAlign = "right";
  ctx.fillStyle = "rgba(251, 191, 36, 0.9)";
  ctx.fillText(stateLabel, x0 + panelW - 12, y0 + 14);

  // Inner plot box for normalized 0..1 landmarks
  const padX = 16;
  const padTop = 28;
  const padBottom = 14;
  const plotW = panelW - padX * 2;
  const plotH = panelH - padTop - padBottom;

  const project = (idx: number) => {
    const pt = landmarks[idx];
    return {
      px: x0 + padX + Math.min(1, Math.max(0, pt.x)) * plotW,
      py: y0 + padTop + Math.min(1, Math.max(0, pt.y)) * plotH,
    };
  };

  // Draw 21 neon translucent bone edges
  ctx.save();
  ctx.shadowColor = "rgba(34, 211, 238, 0.8)";
  ctx.shadowBlur = 8;
  ctx.strokeStyle = "rgba(34, 211, 238, 0.72)";
  ctx.lineWidth = 1.8;
  ctx.lineCap = "round";
  for (const [a, b] of HAND_CONNECTIONS) {
    const pa = project(a);
    const pb = project(b);
    ctx.beginPath();
    ctx.moveTo(pa.px, pa.py);
    ctx.lineTo(pb.px, pb.py);
    ctx.stroke();
  }

  // Draw 21 landmark nodes (fingertips highlighted amber/bright cyan)
  for (let i = 0; i < landmarks.length; i++) {
    const { px, py } = project(i);
    const isTip = FINGERTIP_INDICES.has(i);
    const isWrist = i === 0;
    ctx.fillStyle = isTip
      ? AMBER_BRIGHT
      : isWrist
        ? "#ffffff"
        : CYAN_BRIGHT;
    ctx.beginPath();
    ctx.arc(px, py, isTip ? 3.2 : isWrist ? 3.4 : 2.1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  ctx.restore();
}

function drawPointerRing(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pointer: HudPointerRenderState,
  smoothing: HudSmoothingState,
): void {
  const px = Math.min(width, Math.max(0, pointer.x * width));
  const py = Math.min(height, Math.max(0, pointer.y * height));
  const isPressed = pointer.phase === "pressed";
  const isDragging = pointer.phase === "dragging";

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, pointer.alpha));

  if (isDragging) {
    const last = smoothing.pointerTrail[smoothing.pointerTrail.length - 1];
    if (!last || Math.hypot(px - last.x, py - last.y) >= 1.5) {
      smoothing.pointerTrail.push({ x: px, y: py });
      if (smoothing.pointerTrail.length > 10) {
        smoothing.pointerTrail.shift();
      }
    }

    // Amber trailing glow behind dragged cursor
    const len = smoothing.pointerTrail.length;
    for (let i = 0; i < len; i++) {
      const pt = smoothing.pointerTrail[i];
      const t = (i + 1) / len;
      const trailRadius = pointer.radius * (0.45 + 0.55 * t);
      const grad = ctx.createRadialGradient(
        pt.x,
        pt.y,
        0,
        pt.x,
        pt.y,
        trailRadius * 1.9,
      );
      grad.addColorStop(0, `rgba(245, 158, 11, ${(0.38 * t).toFixed(3)})`);
      grad.addColorStop(1, "rgba(245, 158, 11, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, trailRadius * 1.9, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    smoothing.pointerTrail = [];
  }

  // Ambient halo around cursor
  const haloRadius = pointer.radius * (isDragging ? 2.1 : 1.8);
  const halo = ctx.createRadialGradient(px, py, 0, px, py, haloRadius);
  if (isDragging) {
    halo.addColorStop(0, "rgba(245, 158, 11, 0.32)");
    halo.addColorStop(1, "rgba(245, 158, 11, 0)");
  } else {
    const haloAlpha = 0.14 + 0.24 * pointer.brightness;
    halo.addColorStop(0, `rgba(34, 211, 238, ${haloAlpha.toFixed(3)})`);
    halo.addColorStop(1, "rgba(34, 211, 238, 0)");
  }
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(px, py, haloRadius, 0, Math.PI * 2);
  ctx.fill();

  // Filled state for 'pressed' (cyan) or 'dragging' (amber-cyan)
  if (isPressed || isDragging) {
    ctx.fillStyle = isDragging
      ? "rgba(245, 158, 11, 0.34)"
      : "rgba(34, 211, 238, 0.44)";
    ctx.beginPath();
    ctx.arc(px, py, pointer.radius, 0, Math.PI * 2);
    ctx.fill();
  }

  // Main glowing ring
  ctx.save();
  ctx.shadowColor = isDragging
    ? AMBER_GLOW
    : `rgba(34, 211, 238, ${(0.45 + 0.55 * pointer.brightness).toFixed(3)})`;
  ctx.shadowBlur = 10 + 14 * pointer.brightness;
  ctx.strokeStyle = isDragging
    ? AMBER_BRIGHT
    : isPressed
      ? "#cffafe"
      : `rgba(103, 232, 249, ${(0.55 + 0.45 * pointer.brightness).toFixed(3)})`;
  ctx.lineWidth = isPressed ? 2.8 : 2.0 + 1.2 * pointer.brightness;
  if (pointer.dashed) {
    ctx.setLineDash([5, 4]);
  }
  ctx.beginPath();
  ctx.arc(px, py, pointer.radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Crisp center pinpoint dot
  ctx.fillStyle = isDragging ? AMBER_BRIGHT : "#ecfeff";
  ctx.beginPath();
  ctx.arc(px, py, isPressed ? 3 : 2.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawPointerWindowActionRing(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  action: HudPointerWindowActionRenderState,
): void {
  const isRed = action.accent === "red";
  const accent = isRed ? RED_ACCENT : undefined;
  const strokeColor = isRed ? RED_ACCENT.bright : CYAN_BRIGHT;

  drawCyanProgressRing(
    ctx,
    width,
    height,
    { x: action.x, y: action.y, z: 0 },
    action.progress,
    action.label,
    (cx, cy) => {
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      if (action.kind === "close") {
        ctx.moveTo(cx - 10, cy - 10);
        ctx.lineTo(cx + 10, cy + 10);
        ctx.moveTo(cx + 10, cy - 10);
        ctx.lineTo(cx - 10, cy + 10);
      } else if (action.kind === "maximize") {
        ctx.moveTo(cx - 10, cy - 10);
        ctx.lineTo(cx + 10, cy - 10);
        ctx.lineTo(cx + 10, cy + 10);
        ctx.lineTo(cx - 10, cy + 10);
        ctx.closePath();
      } else {
        ctx.moveTo(cx - 11, cy);
        ctx.lineTo(cx + 11, cy);
      }
      ctx.stroke();
    },
    accent,
  );
}

function drawPointerWindowActionFlash(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  flash: HudPointerWindowActionFlashRenderState,
): void {
  const cx = Math.min(width - 80, Math.max(80, flash.x * width));
  const cy = Math.min(height - 80, Math.max(80, flash.y * height));
  const isRed = flash.accent === "red";
  const accent = isRed ? RED_ACCENT.primary : CYAN_PRIMARY;
  const bright = isRed ? RED_ACCENT.bright : CYAN_BRIGHT;
  const glow = isRed ? RED_ACCENT.glow : CYAN_GLOW;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, flash.alpha));
  ctx.font = "700 12px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textWidth = ctx.measureText(flash.label).width;
  const pillW = Math.max(96, textWidth + 28);
  const pillH = 28;
  const pillX = cx - pillW / 2;
  const pillY = cy - pillH / 2;

  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 16;
  ctx.fillStyle = DARK_PLATE;
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 8);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = bright;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(flash.label, cx, cy + 0.5);
  ctx.restore();
}

function drawModeBadge(
  ctx: CanvasRenderingContext2D,
  width: number,
  badge: HudModeBadgeRenderState,
): void {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, badge.alpha));

  ctx.font = "700 12px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textWidth = ctx.measureText(badge.label).width;
  const pillW = Math.max(188, textWidth + 44);
  const pillH = 34;
  const pillX = width / 2 - pillW / 2;
  const pillY = 36;
  const accent = badge.pointerMode ? CYAN_PRIMARY : AMBER_PRIMARY;
  const glow = badge.pointerMode ? CYAN_GLOW : AMBER_GLOW;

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

  // Status indicator dot
  ctx.fillStyle = badge.pointerMode ? CYAN_BRIGHT : AMBER_BRIGHT;
  ctx.beginPath();
  ctx.arc(pillX + 16, pillY + pillH / 2, 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(badge.label, width / 2 + 6, pillY + pillH / 2 + 0.5);

  ctx.restore();
}

export function renderHudFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: HudRenderFrame,
  smoothing: HudSmoothingState,
  now: number,
): void {
  // Always clear full transparent canvas first — IDLE leaves zero pixels drawn
  ctx.clearRect(0, 0, width, height);

  if (frame.isIdleClean) {
    smoothing.initialized = false;
    smoothing.pointerTrail = [];
    return;
  }

  const { visual } = frame;

  // Smooth interpolation at 60fps
  if (!smoothing.initialized) {
    smoothing.x = visual.anchor.x;
    smoothing.y = visual.anchor.y;
    smoothing.progress = visual.progress;
    smoothing.volume = visual.volume ?? smoothing.volume;
    smoothing.scrollVelocity = frame.scrollVelocity;
    smoothing.initialized = true;
  } else {
    smoothing.x = lerp(smoothing.x, visual.anchor.x, 0.34);
    smoothing.y = lerp(smoothing.y, visual.anchor.y, 0.34);
    smoothing.progress =
      visual.state === "DWELLING"
        ? lerp(smoothing.progress, visual.progress, 0.42)
        : visual.progress;
    if (visual.volume !== undefined) {
      smoothing.volume = lerp(smoothing.volume, visual.volume, 0.4);
    }
    smoothing.scrollVelocity = lerp(
      smoothing.scrollVelocity,
      frame.scrollVelocity,
      0.35,
    );
  }

  const { cx, cy } = toScreenCoords(smoothing.x, smoothing.y, width, height);

  if (visual.visible) {
    if (visual.state === "DWELLING") {
      drawDwellingReticle(
        ctx,
        cx,
        cy,
        smoothing.progress,
        visual.gesture,
        visual.label,
        now,
      );
    } else if (visual.state === "TRIGGERED") {
      drawTriggeredPulse(
        ctx,
        cx,
        cy,
        visual.gesture,
        visual.label,
        frame.triggerProgress,
        frame.triggerAlpha,
      );
    } else if (visual.state === "CONTINUOUS_ACTIVE") {
      if (frame.continuousChannel === "scroll" || visual.gesture === "PEACE_SCROLL") {
        drawScrollGauge(ctx, cx, cy, smoothing.scrollVelocity, now);
      } else {
        drawVolumeGauge(ctx, cx, cy, smoothing.volume, now);
      }
    }
  }

  if (frame.pointer) {
    drawPointerRing(ctx, width, height, frame.pointer, smoothing);
  } else {
    smoothing.pointerTrail = [];
  }

  if (frame.pointerWindowAction) {
    drawPointerWindowActionRing(ctx, width, height, frame.pointerWindowAction);
  } else if (frame.pointerWindowActionFlash) {
    drawPointerWindowActionFlash(
      ctx,
      width,
      height,
      frame.pointerWindowActionFlash,
    );
  }

  if (frame.modeBadge) {
    drawModeBadge(ctx, width, frame.modeBadge);
  }

  if (frame.shouldRenderSkeleton && visual.debugSkeleton) {
    drawStarkDebugSkeleton(
      ctx,
      visual.debugSkeleton,
      visual.state,
      width,
      height,
    );
  }
}
