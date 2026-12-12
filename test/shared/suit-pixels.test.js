import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SUIT_GRID,
  getSuitRects,
  getSuitSize,
} from "../../src/shared/suit-pixels.js";

/** @param {import("../../src/backend/poker/deck.js").Suit} suit */
function pixelsOf(suit) {
  return getSuitRects(suit).flatMap(([x, y, width]) =>
    Array.from({ length: width }, (_, offset) => `${x + offset},${y}`),
  );
}

describe("suit pixels", () => {
  for (const suit of /** @type {const} */ (["h", "d", "c", "s"])) {
    it(`draws ${suit} symmetric, within the room every suit has`, () => {
      const { columns, rows } = getSuitSize(suit);
      const pixels = pixelsOf(suit);
      const mirrored = pixels.map((pixel) => {
        const [x, y] = pixel.split(",").map(Number);
        return `${columns - 1 - x},${y}`;
      });

      assert.ok(columns <= SUIT_GRID && rows <= SUIT_GRID);
      assert.deepEqual(new Set(mirrored), new Set(pixels));
    });
  }

  it("draws the diamond taller than wide, as fonts do", () => {
    const { columns, rows } = getSuitSize("d");

    assert.ok(rows > columns);
  });

  it("mirrors the diamond's top and bottom halves", () => {
    const { rows } = getSuitSize("d");
    const pixels = pixelsOf("d");
    const flipped = pixels.map((pixel) => {
      const [x, y] = pixel.split(",").map(Number);
      return `${x},${rows - 1 - y}`;
    });

    assert.deepEqual(new Set(flipped), new Set(pixels));
  });
});
