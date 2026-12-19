#!/usr/bin/env node
/**
 * Generates the README banner and one illustration per hand gesture as plain SVG files.
 *
 *   node scripts/render-readme-assets.mjs
 *
 * Output: docs/assets/banner.svg and docs/assets/gestures/*.svg
 * The hands are stylised skeleton diagrams drawn in the same cyan "HUD" look as the app overlay:
 * dim stubs = curled fingers, bright bones = extended fingers, arrows = motion, ring = hold time.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "docs", "assets");
const GESTURES = join(OUT, "gestures");
mkdirSync(GESTURES, { recursive: true });

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const CYAN = "#22d3ee";
const CYAN_BRIGHT = "#67e8f9";
const RED = "#fb7185";

/* ------------------------------ hand geometry ------------------------------ */

const MCP = {
  index: { x: 74, y: 140, angle: -98, len: 88 },
  middle: { x: 98, y: 132, angle: -90, len: 96 },
  ring: { x: 121, y: 138, angle: -82, len: 88 },
  pinky: { x: 142, y: 152, angle: -72, len: 68 },
};
const THUMB_BASE = { x: 66, y: 190 };
const FRACTIONS = [0, 0.42, 0.72, 1];

const rad = (deg) => (deg * Math.PI) / 180;

/** Straight finger (or foreshortened stub when curled) as four joint points. */
function fingerPoints(name, { open, angle }) {
  const m = MCP[name];
  const a = rad(angle ?? m.angle);
  const len = m.len * (open ? 1 : 0.34);
  return FRACTIONS.map((f) => ({ x: m.x + Math.cos(a) * len * f, y: m.y + Math.sin(a) * len * f }));
}

/** Thumb as joint points from a polyline description (absolute local coordinates). */
const THUMBS = {
  open: [THUMB_BASE, { x: 44, y: 166 }, { x: 30, y: 146 }, { x: 20, y: 126 }],
  tucked: [THUMB_BASE, { x: 78, y: 182 }, { x: 90, y: 174 }, { x: 98, y: 168 }],
  up: [THUMB_BASE, { x: 60, y: 150 }, { x: 58, y: 110 }, { x: 58, y: 72 }],
  sideways: [THUMB_BASE, { x: 46, y: 187 }, { x: 28, y: 185 }, { x: 8, y: 184 }],
  shaka: [THUMB_BASE, { x: 46, y: 178 }, { x: 28, y: 168 }, { x: 8, y: 158 }],
  pointerL: [THUMB_BASE, { x: 46, y: 180 }, { x: 28, y: 170 }, { x: 10, y: 160 }],
};

/** Pose definitions: which fingers are extended, thumb style, optional angle overrides. */
const POSES = {
  openPalm: { fingers: { index: 1, middle: 1, ring: 1, pinky: 1 }, thumb: "open" },
  fist: { fingers: {}, thumb: "tucked" },
  two: {
    fingers: { index: 1, middle: 1 },
    thumb: "tucked",
    angles: { index: -104, middle: -78 },
  },
  three: {
    fingers: { index: 1, middle: 1, ring: 1 },
    thumb: "tucked",
    angles: { index: -102, middle: -90, ring: -78 },
  },
  thumbsUp: { fingers: {}, thumb: "up", active: ["thumb"] },
  sideways: { fingers: {}, thumb: "sideways", active: ["thumb"] },
  shaka: { fingers: { pinky: 1 }, thumb: "shaka", active: ["thumb", "pinky"] },
  pointerL: { fingers: { index: 1 }, thumb: "pointerL", active: ["thumb", "index"], marker: "midpoint" },
  pinch: {
    fingers: { middle: 1, ring: 1, pinky: 1 },
    thumb: "pinch",
    custom: {
      index: [{ x: 74, y: 140 }, { x: 64, y: 126 }, { x: 66, y: 114 }, { x: 78, y: 108 }],
      thumb: [THUMB_BASE, { x: 58, y: 160 }, { x: 62, y: 130 }, { x: 78, y: 108 }],
    },
    active: ["thumb", "index"],
    marker: "contact",
  },
};

/* --------------------------------- drawing --------------------------------- */

const pts = (p) => p.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(" ");

function bone(points, { color, state }) {
  const dim = state === "dim";
  const glow = state === "active";
  const body = dim ? "#12394a" : "#0e5f78";
  const hi = dim ? `${color}66` : CYAN_BRIGHT;
  const dot = dim ? `${color}88` : "#ecfeff";
  let s = "";
  if (glow) s += `<polyline points="${pts(points)}" fill="none" stroke="${color}" stroke-opacity="0.35" stroke-width="22" stroke-linecap="round" stroke-linejoin="round" filter="url(#blur)"/>`;
  s += `<polyline points="${pts(points)}" fill="none" stroke="${body}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>`;
  s += `<polyline points="${pts(points)}" fill="none" stroke="${hi}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`;
  for (const q of points) s += `<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="3.2" fill="${dot}"/>`;
  return s;
}

/** Returns an SVG group (local 200x240 box) for a pose. */
function hand(poseName, { color = CYAN } = {}) {
  const pose = POSES[poseName];
  const active = new Set(pose.active ?? []);
  let s = `<g>`;
  // palm
  s += `<polygon points="72,228 128,228 152,170 144,150 121,138 98,132 74,140 62,176" fill="${color}" fill-opacity="0.10" stroke="${color}" stroke-opacity="0.45" stroke-width="1.6" stroke-linejoin="round"/>`;
  s += `<circle cx="100" cy="222" r="3.4" fill="#ecfeff" fill-opacity="0.8"/>`;
  // fingers
  for (const name of ["pinky", "ring", "middle", "index"]) {
    const open = (pose.fingers[name] ?? 0) > 0;
    const points = pose.custom?.[name] ?? fingerPoints(name, { open, angle: pose.angles?.[name] });
    const state = pose.custom?.[name] || active.has(name) ? "active" : open ? "open" : "dim";
    s += bone(points, { color, state });
  }
  // thumb
  const thumbPoints = pose.custom?.thumb ?? THUMBS[pose.thumb];
  const thumbOpen = pose.thumb !== "tucked";
  s += bone(thumbPoints, { color, state: active.has("thumb") ? "active" : thumbOpen ? "open" : "dim" });
  // markers
  if (pose.marker === "contact") {
    s += `<circle cx="78" cy="108" r="10" fill="none" stroke="${CYAN_BRIGHT}" stroke-width="2"/><circle cx="78" cy="108" r="3" fill="${CYAN_BRIGHT}"/>`;
  }
  if (pose.marker === "midpoint") {
    const t = THUMBS.pointerL[3];
    const i = fingerPoints("index", { open: true })[3];
    const mx = (t.x + i.x) / 2;
    const my = (t.y + i.y) / 2;
    s += `<line x1="${t.x}" y1="${t.y}" x2="${i.x.toFixed(1)}" y2="${i.y.toFixed(1)}" stroke="${CYAN_BRIGHT}" stroke-opacity="0.6" stroke-width="1.6" stroke-dasharray="4 4"/>`;
    s += `<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9" fill="none" stroke="${CYAN_BRIGHT}" stroke-width="2"/>`;
    s += `<line x1="${(mx - 14).toFixed(1)}" y1="${my.toFixed(1)}" x2="${(mx + 14).toFixed(1)}" y2="${my.toFixed(1)}" stroke="${CYAN_BRIGHT}" stroke-width="1.6"/>`;
    s += `<line x1="${mx.toFixed(1)}" y1="${(my - 14).toFixed(1)}" x2="${mx.toFixed(1)}" y2="${(my + 14).toFixed(1)}" stroke="${CYAN_BRIGHT}" stroke-width="1.6"/>`;
  }
  return s + `</g>`;
}

const arrowHead = (x, y, deg, color) => {
  const a = rad(deg);
  const l = 9;
  const p1 = `${(x - Math.cos(a - 0.5) * l).toFixed(1)},${(y - Math.sin(a - 0.5) * l).toFixed(1)}`;
  const p2 = `${(x - Math.cos(a + 0.5) * l).toFixed(1)},${(y - Math.sin(a + 0.5) * l).toFixed(1)}`;
  return `<polygon points="${x.toFixed(1)},${y.toFixed(1)} ${p1} ${p2}" fill="${color}"/>`;
};

function overlay(kind, color, { crowded = false } = {}) {
  const c = CYAN_BRIGHT;
  switch (kind) {
    case "lr": // horizontal swipe, double headed, above the hand
      return `<g><line x1="46" y1="14" x2="154" y2="14" stroke="${c}" stroke-width="3" stroke-linecap="round" stroke-dasharray="1 8"/>${arrowHead(30, 14, 180, c)}${arrowHead(170, 14, 0, c)}</g>`;
    case "ud": // vertical movement, double headed, right of the hand
      return `<g><line x1="184" y1="70" x2="184" y2="190" stroke="${c}" stroke-width="3" stroke-linecap="round" stroke-dasharray="1 8"/>${arrowHead(184, 54, -90, c)}${arrowHead(184, 206, 90, c)}</g>`;
    case "move": // free movement: four-way cross (top-left when the hold ring already uses the top-right)
      return `<g transform="translate(${crowded ? 34 : 170} 40)"><line x1="-18" y1="0" x2="18" y2="0" stroke="${c}" stroke-width="3"/><line x1="0" y1="-18" x2="0" y2="18" stroke="${c}" stroke-width="3"/>${arrowHead(-22, 0, 180, c)}${arrowHead(22, 0, 0, c)}${arrowHead(0, -22, -90, c)}${arrowHead(0, 22, 90, c)}</g>`;
    case "hold": // progress ring, top-right
      return `<g transform="translate(168 34)"><circle r="16" fill="none" stroke="${color}" stroke-opacity="0.25" stroke-width="5"/><path d="M0,-16 A16,16 0 1 1 -15.2,4.9" fill="none" stroke="${color === RED ? RED : c}" stroke-width="5" stroke-linecap="round"/></g>`;
    default:
      return "";
  }
}

const DEFS = `<defs>
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0d1a2d"/><stop offset="1" stop-color="#070d19"/></linearGradient>
<filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="5"/></filter>
</defs>`;

function card(file, { pose, title, caption, over = [], accent = CYAN, ring = false }) {
  const overlays = [...over, ...(ring ? ["hold"] : [])].map((k) => overlay(k, accent, { crowded: ring })).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="300" viewBox="0 0 220 300" role="img" aria-label="${title}: ${caption}">
<title>${title} - ${caption}</title>
${DEFS}
<rect x="1" y="1" width="218" height="298" rx="18" fill="url(#bg)" stroke="${accent}" stroke-opacity="0.35" stroke-width="2"/>
<g transform="translate(10 18) scale(1)">${hand(pose, { color: accent })}${overlays}</g>
<text x="110" y="266" text-anchor="middle" font-family="${FONT}" font-size="14" font-weight="700" letter-spacing="1.2" fill="${accent === RED ? "#fecdd3" : "#e0f7ff"}">${title}</text>
<text x="110" y="286" text-anchor="middle" font-family="${FONT}" font-size="11.5" fill="#8aa4b8">${caption}</text>
</svg>
`;
  writeFileSync(join(GESTURES, `${file}.svg`), svg);
}

/* --------------------------------- gestures -------------------------------- */

const G = [
  // switching modes (always available)
  ["shaka", { pose: "shaka", title: "SHAKA", caption: "hold 1.2 s · switch mode", ring: true }],
  ["thumb-sideways", { pose: "sideways", title: "THUMB SIDEWAYS", caption: "hold 1.2 s · idle on / off", ring: true }],
  // normal mode
  ["open-palm", { pose: "openPalm", title: "OPEN PALM", caption: "hold · play / pause", ring: true }],
  ["swipe", { pose: "openPalm", title: "SWIPE", caption: "left / right · slides, skip", over: ["lr"] }],
  ["pinch-volume", { pose: "pinch", title: "PINCH + MOVE", caption: "up / down · volume", over: ["ud"] }],
  ["fist-mute", { pose: "fist", title: "FIST", caption: "hold · mute microphone", ring: true }],
  ["peace-scroll", { pose: "two", title: "PEACE + MOVE", caption: "up / down · scroll", over: ["ud"] }],
  // window mode
  ["two-fingers", { pose: "two", title: "TWO FINGERS", caption: "swipe, then lower · pick window", over: ["lr"] }],
  ["pinch-grab", { pose: "pinch", title: "PINCH + DRAG", caption: "hold · grab, move, snap", over: ["move"], ring: true }],
  ["fist-minimise", { pose: "fist", title: "FIST", caption: "hold · minimise window", ring: true }],
  ["thumbs-up", { pose: "thumbsUp", title: "THUMBS UP", caption: "hold · new window", ring: true }],
  ["three-fingers", { pose: "three", title: "THREE FINGERS", caption: "swipe · switch desktop", over: ["lr"] }],
  ["palm-mission-control", { pose: "openPalm", title: "PALM + SWIPE", caption: "up / down · Mission Control", over: ["ud"] }],
  // cursor mode
  ["cursor-l", { pose: "pointerL", title: "L-SHAPE", caption: "move · cursor", over: ["move"] }],
  ["cursor-pinch", { pose: "pinch", title: "PINCH", caption: "click · hold to drag" }],
  ["cursor-close", { pose: "fist", title: "PINCH, THEN FIST", caption: "hold · close window", ring: true, accent: RED }],
  ["cursor-maximise", { pose: "openPalm", title: "PINCH, THEN PALM", caption: "hold · maximise window", ring: true }],
  ["cursor-minimise", { pose: "two", title: "PINCH, THEN 2 FINGERS", caption: "hold · minimise window", ring: true }],
];
for (const [file, spec] of G) card(file, spec);

/* ---------------------------------- banner --------------------------------- */

function banner() {
  const W = 1280;
  const H = 360;
  const grid = [];
  for (let x = 0; x <= W; x += 40) grid.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}"/>`);
  for (let y = 0; y <= H; y += 40) grid.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}"/>`);
  const pill = (x, y, w, label) =>
    `<g transform="translate(${x} ${y})"><rect width="${w}" height="30" rx="15" fill="#0b2536" stroke="${CYAN}" stroke-opacity="0.55"/><text x="${w / 2}" y="20" text-anchor="middle" font-family="${FONT}" font-size="13" font-weight="600" letter-spacing="1.4" fill="#a5f3fc">${label}</text></g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="AirDeck - control your Mac with your hands">
<title>AirDeck - control your Mac with your hands</title>
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#050816"/><stop offset="0.6" stop-color="#0a1830"/><stop offset="1" stop-color="#0b2a44"/></linearGradient>
<linearGradient id="title" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#67e8f9"/></linearGradient>
<radialGradient id="glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#22d3ee" stop-opacity="0.35"/><stop offset="1" stop-color="#22d3ee" stop-opacity="0"/></radialGradient>
<filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="5"/></filter>
</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>
<g stroke="${CYAN}" stroke-opacity="0.06">${grid.join("")}</g>
<circle cx="1020" cy="180" r="230" fill="url(#glow)"/>
<g fill="none" stroke="${CYAN}"><circle cx="1020" cy="170" r="150" stroke-opacity="0.18" stroke-width="2"/><circle cx="1020" cy="170" r="120" stroke-opacity="0.30" stroke-width="2" stroke-dasharray="6 10"/><path d="M1020,20 A150,150 0 0 1 1170,170" stroke-opacity="0.9" stroke-width="5" stroke-linecap="round"/></g>
<g transform="translate(900 40) scale(1.2)">${hand("openPalm")}</g>
<text x="80" y="170" font-family="${FONT}" font-size="104" font-weight="800" letter-spacing="-2" fill="url(#title)">AirDeck</text>
<text x="84" y="222" font-family="${FONT}" font-size="30" font-weight="500" fill="#cfeaf7">Control your Mac with your bare hands.</text>
<text x="84" y="260" font-family="${FONT}" font-size="19" fill="#7fa2b8">Webcam hand tracking · private, on-device · no wearables, no cloud</text>
${pill(84, 288, 138, "WINDOW MODE")}${pill(234, 288, 138, "CURSOR MODE")}${pill(384, 288, 128, "GESTURES")}
</svg>
`;
  writeFileSync(join(OUT, "banner.svg"), svg);
}
banner();

console.log(`wrote banner.svg and ${G.length} gesture cards to ${OUT}`);
