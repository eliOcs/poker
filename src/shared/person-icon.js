/**
 * The pixel-art person that stands for a player without an avatar, as
 * [x, y, width, height] rectangles on a square grid, so the browser can draw
 * it as SVG and the server on a canvas.
 */
export const PERSON_ICON = {
  size: 24,
  /** @type {[number, number, number, number][]} */
  rects: [
    [9, 2, 6, 2],
    [9, 10, 6, 2],
    [15, 4, 2, 6],
    [7, 4, 2, 6],
    [4, 18, 2, 4],
    [18, 18, 2, 4],
    [8, 14, 8, 2],
    [6, 16, 2, 2],
    [16, 16, 2, 2],
  ],
};
