/**
 * Card suits as pixel art, drawn alike by the browser and the server, so a
 * card looks the same everywhere: the pixel font has no suit symbols, and
 * the server has no other font to fall back on. Each suit is a list of rows,
 * "X" for a pixel, centered in a square of SUIT_GRID pixels.
 * @typedef {import("../backend/poker/deck.js").Suit} Suit
 */

export const SUIT_GRID = 16;

/** @type {Record<Suit, string[]>} */
const SUIT_PIXELS = {
  h: [
    "..XXX....XXX..",
    ".XXXXX..XXXXX.",
    "XXXXXX..XXXXXX",
    "XXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXX",
    ".XXXXXXXXXXXX.",
    "..XXXXXXXXXX..",
    "...XXXXXXXX...",
    "....XXXXXX....",
    ".....XXXX.....",
    "......XX......",
  ],
  d: [
    "......XX......",
    "......XX......",
    ".....XXXX.....",
    "....XXXXXX....",
    "...XXXXXXXX...",
    "..XXXXXXXXXX..",
    ".XXXXXXXXXXXX.",
    "XXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXX",
    ".XXXXXXXXXXXX.",
    "..XXXXXXXXXX..",
    "...XXXXXXXX...",
    "....XXXXXX....",
    ".....XXXX.....",
    "......XX......",
    "......XX......",
  ],
  c: [
    "......XXXX......",
    ".....XXXXXX.....",
    "....XXXXXXXX....",
    "....XXXXXXXX....",
    "....XXXXXXXX....",
    ".....XXXXXX.....",
    "..XXX..XX..XXX..",
    ".XXXXXXXXXXXXXX.",
    "XXXXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXXXX",
    ".XXXXX.XX.XXXXX.",
    "..XXX..XX..XXX..",
    ".......XX.......",
    "......XXXX......",
    ".....XXXXXX.....",
  ],
  s: [
    "......XX......",
    ".....XXXX.....",
    "....XXXXXX....",
    "...XXXXXXXX...",
    "..XXXXXXXXXX..",
    ".XXXXXXXXXXXX.",
    "XXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXX",
    ".XXXX.XX.XXXX.",
    "..XX..XX..XX..",
    "......XX......",
    ".....XXXX.....",
    "....XXXXXX....",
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
