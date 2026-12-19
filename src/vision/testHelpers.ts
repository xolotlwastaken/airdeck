import type { Landmarks21, Point3 } from "../contracts/gestures";

export interface HandPlacement {
  wristX?: number;
  wristY?: number;
  scale?: number;
}

function makeBaseHand(placement: HandPlacement = {}): Point3[] {
  const wx = placement.wristX ?? 0.5;
  const wy = placement.wristY ?? 0.65;
  const s = placement.scale ?? 1.0;

  // 21 landmarks for an open palm facing camera, fingers pointing up (-y).
  // handSize(0 -> 9) = 0.20 * s
  const offsets: Array<[number, number, number]> = [
    // 0: WRIST
    [0.0, 0.0, 0.0],
    // 1..4: THUMB (CMC, MCP, IP, TIP) - extended outward left (-x)
    [-0.06, -0.05, 0.0],
    [-0.10, -0.10, 0.0],
    [-0.14, -0.14, 0.0],
    [-0.19, -0.18, 0.0],
    // 5..8: INDEX (MCP, PIP, DIP, TIP)
    [-0.06, -0.18, 0.0],
    [-0.07, -0.26, 0.0],
    [-0.075, -0.32, 0.0],
    [-0.08, -0.38, 0.0],
    // 9..12: MIDDLE (MCP, PIP, DIP, TIP)
    [0.0, -0.20, 0.0],
    [0.0, -0.29, 0.0],
    [0.0, -0.35, 0.0],
    [0.0, -0.41, 0.0],
    // 13..16: RING (MCP, PIP, DIP, TIP)
    [0.06, -0.19, 0.0],
    [0.07, -0.27, 0.0],
    [0.075, -0.33, 0.0],
    [0.08, -0.38, 0.0],
    // 17..20: PINKY (MCP, PIP, DIP, TIP)
    [0.11, -0.16, 0.0],
    [0.12, -0.23, 0.0],
    [0.13, -0.28, 0.0],
    [0.14, -0.32, 0.0],
  ];

  return offsets.map(([dx, dy, dz]) => ({
    x: wx + dx * s,
    y: wy + dy * s,
    z: dz * s,
  }));
}

function curlFinger(pts: Point3[], mcp: number, pip: number, dip: number, tip: number): void {
  const wrist = pts[0];
  const pPip = pts[pip];
  // Pull DIP and TIP back toward wrist so dist(tip, wrist) < dist(pip, wrist) * 0.85
  pts[dip] = {
    x: (pPip.x + pts[mcp].x) / 2,
    y: (pPip.y + pts[mcp].y) / 2,
    z: pPip.z,
  };
  pts[tip] = {
    x: wrist.x + (pts[mcp].x - wrist.x) * 0.75,
    y: wrist.y + (pts[mcp].y - wrist.y) * 0.75,
    z: pPip.z,
  };
}

function curlThumb(pts: Point3[]): void {
  // Pull thumb tip closer to pinky MCP (17) than thumb IP (3)
  const ip = pts[3];
  const pinkyMcp = pts[17];
  pts[4] = {
    x: ip.x + (pinkyMcp.x - ip.x) * 0.4,
    y: ip.y + (pinkyMcp.y - ip.y) * 0.4,
    z: ip.z,
  };
}

export function makeOpenPalm(placement?: HandPlacement): Landmarks21 {
  return makeBaseHand(placement);
}

export function makeEdgeOnOpenPalm(placement?: HandPlacement): Landmarks21 {
  const pts = makeBaseHand(placement);
  const wx = pts[0].x;
  // Collapse horizontal spread into z depth (palm turned 90 deg edge-on)
  for (let i = 1; i < 21; i++) {
    const dx = pts[i].x - wx;
    pts[i] = { x: wx + dx * 0.05, y: pts[i].y, z: dx };
  }
  return pts;
}

export function makeFist(placement?: HandPlacement): Landmarks21 {
  const pts = makeBaseHand(placement);
  curlThumb(pts);
  curlFinger(pts, 5, 6, 7, 8);
  curlFinger(pts, 9, 10, 11, 12);
  curlFinger(pts, 13, 14, 15, 16);
  curlFinger(pts, 17, 18, 19, 20);
  return pts;
}

export function makePeace(placement?: HandPlacement): Landmarks21 {
  const pts = makeBaseHand(placement);
  curlThumb(pts);
  curlFinger(pts, 13, 14, 15, 16);
  curlFinger(pts, 17, 18, 19, 20);
  return pts;
}

export function makePinch(
  placement: HandPlacement & { pinchRatio?: number; midpointY?: number } = {},
): Landmarks21 {
  const pts = makeBaseHand(placement);
  const handSize = Math.hypot(pts[9].x - pts[0].x, pts[9].y - pts[0].y);
  const ratio = placement.pinchRatio ?? 0.15;
  const halfDist = (ratio * handSize) / 2;

  const midX = pts[0].x - 0.05 * (placement.scale ?? 1.0);
  const midY = placement.midpointY ?? pts[0].y - 0.30 * (placement.scale ?? 1.0);

  pts[4] = { x: midX - halfDist, y: midY, z: 0 };
  pts[8] = { x: midX + halfDist, y: midY, z: 0 };
  return pts;
}

export function makeShush(placement: HandPlacement = {}): Landmarks21 {
  // Position wrist so index tip (8) lands cleanly inside mouth zone (y < 0.35, 0.3 < x < 0.7)
  const pts = makeBaseHand({
    wristX: placement.wristX ?? 0.55,
    wristY: placement.wristY ?? 0.60,
    scale: placement.scale ?? 1.0,
  });
  curlThumb(pts);
  curlFinger(pts, 9, 10, 11, 12);
  curlFinger(pts, 13, 14, 15, 16);
  curlFinger(pts, 17, 18, 19, 20);
  return pts;
}

export function translateLandmarks(landmarks: Landmarks21, dx: number, dy: number): Landmarks21 {
  return landmarks.map((p) => ({ x: p.x + dx, y: p.y + dy, z: p.z }));
}
