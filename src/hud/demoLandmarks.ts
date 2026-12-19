import type { Landmarks21 } from "../contracts/gestures";

/**
 * Generates an anatomically proportioned 21-point synthetic hand skeleton
 * in normalized 0..1 coordinates for browser dev preview and HUD test triggers.
 */
export function createDemoHandLandmarks(phaseRad = 0): Landmarks21 {
  const dx = Math.sin(phaseRad) * 0.035;
  const dy = Math.cos(phaseRad * 0.8) * 0.02;

  const base: Array<[number, number]> = [
    // 0: Wrist
    [0.5, 0.84],
    // 1-4: Thumb
    [0.39, 0.77],
    [0.31, 0.67],
    [0.25, 0.57],
    [0.21, 0.48],
    // 5-8: Index
    [0.41, 0.56],
    [0.38, 0.42],
    [0.36, 0.3],
    [0.35, 0.19],
    // 9-12: Middle
    [0.5, 0.53],
    [0.5, 0.37],
    [0.5, 0.25],
    [0.5, 0.14],
    // 13-16: Ring
    [0.59, 0.56],
    [0.61, 0.42],
    [0.63, 0.3],
    [0.64, 0.2],
    // 17-20: Pinky
    [0.67, 0.62],
    [0.72, 0.51],
    [0.75, 0.41],
    [0.78, 0.33],
  ];

  return base.map(([x, y], index) => {
    const tipWave =
      index === 4 || index === 8 || index === 12 || index === 16 || index === 20
        ? Math.sin(phaseRad * 1.5 + index) * 0.012
        : 0;
    return {
      x: Math.min(0.96, Math.max(0.04, x + dx + tipWave)),
      y: Math.min(0.96, Math.max(0.04, y + dy - tipWave * 0.6)),
      z: 0,
    };
  });
}
