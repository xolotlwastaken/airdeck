/**
 * Pure geometry helpers for the Window Mode v4/v5 switcher bar.
 *
 * Matches docs/STATE_MACHINE.md "Window Mode v5":
 * - Cards occupy y in [0.02, 0.12] of screen height
 * - n cards distributed evenly across x in [0.15, 0.85] with small gaps
 */

export const BAR_X_MIN = 0.15;
export const BAR_X_MAX = 0.85;
export const BAR_Y_MIN = 0.02;
export const BAR_Y_MAX = 0.12;

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Computes the pixel bounding box of card `index` out of `count` cards
 * in the top switcher bar for a screen of size `screenW` x `screenH`.
 */
export function barCardRect(
  index: number,
  count: number,
  screenW: number,
  screenH: number,
): PixelRect {
  if (count <= 0 || screenW <= 0 || screenH <= 0) {
    return { x: 0, y: 0, w: 0, h: 0 };
  }

  const clampedIndex = Math.max(0, Math.min(count - 1, Math.floor(index)));
  const totalW = (BAR_X_MAX - BAR_X_MIN) * screenW;
  const gap = count > 1 ? Math.min(10, (totalW * 0.15) / (count - 1)) : 0;
  const cardW = (totalW - gap * (count - 1)) / count;
  const x = BAR_X_MIN * screenW + clampedIndex * (cardW + gap);
  const y = BAR_Y_MIN * screenH;
  const h = (BAR_Y_MAX - BAR_Y_MIN) * screenH;

  return { x, y, w: cardW, h };
}

/**
 * Computes the outer glass container rectangle enclosing the switcher bar cards
 * with horizontal room for left/right swipe chevrons.
 */
export function barContainerRect(screenW: number, screenH: number): PixelRect {
  const padX = Math.max(22, Math.min(32, screenW * 0.022));
  const padY = Math.min(8, screenH * 0.008);
  const x = BAR_X_MIN * screenW - padX;
  const y = BAR_Y_MIN * screenH - padY;
  const w = (BAR_X_MAX - BAR_X_MIN) * screenW + padX * 2;
  const h = (BAR_Y_MAX - BAR_Y_MIN) * screenH + padY * 2;
  return { x, y, w, h };
}
