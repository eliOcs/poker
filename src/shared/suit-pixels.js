/**
 * Card suits as pixel art, drawn alike by the browser and the server, so a
 * card looks the same everywhere: the pixel font has no suit symbols, and
 * the server has no other font to fall back on. Each suit is a list of rows,
 * "X" for a pixel, no taller than SUIT_GRID; the diamond is the tallest and
 * narrowest, as in a font.
 * @typedef {import("../backend/poker/deck.js").Suit} Suit
 */

export const SUIT_GRID = 10;

/** @type {Record<Suit, string[]>} */
const SUIT_PIXELS = {
  h: [
    ".XX..XX.",
    "XXXXXXXX",
    "XXXXXXXX",
    "XXXXXXXX",
    ".XXXXXX.",
    "..XXXX..",
    "...XX...",
  ],
  d: [
    "...X...",
    "..XXX..",
    "..XXX..",
    ".XXXXX.",
    "XXXXXXX",
    "XXXXXXX",
    ".XXXXX.",
    "..XXX..",
    "..XXX..",
    "...X...",
  ],
  c: [
    "...XX...",
    "..XXXX..",
    "..XXXX..",
    "XX.XX.XX",
    "XXXXXXXX",
    "XXXXXXXX",
    "...XX...",
    "..XXXX..",
  ],
  s: [
    "...XX...",
    "..XXXX..",
    ".XXXXXX.",
    "XXXXXXXX",
    "XXXXXXXX",
    "XX.XX.XX",
    "...XX...",
    "..XXXX..",
  ],
};

/**
 * @param {Suit} suit
 * @returns {{ columns: number, rows: number }}
 */
export function getSuitSize(suit) {
  const rows = SUIT_PIXELS[suit];
  // Every suit has rows.
  return { columns: /** @type {string} */ (rows[0]).length, rows: rows.length };
}

/**
 * A suit's pixels as [x, y, width, height] rectangles, one for each run of
 * pixels in a row.
 * @param {Suit} suit
 * @returns {[number, number, number, number][]}
 */
export function getSuitRects(suit) {
  return SUIT_PIXELS[suit].flatMap((row, y) =>
    [...row.matchAll(/X+/g)].map(
      /** @returns {[number, number, number, number]} */ (run) => [
        run.index,
        y,
        run[0].length,
        1,
      ],
    ),
  );
}
