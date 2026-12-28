import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sixMaxPosition } from "../../../src/backend/deepcfr/state.js";

/** @typedef {import("../../../src/backend/deepcfr/state.js").SeatIndex} SeatIndex */

const SIX_HANDED = [100, 100, 100, 100, 100, 100];
const FOUR_HANDED = [100, 0, 100, 100, 0, 100];
const EMPTY_BUTTON = [0, 100, 100, 100, 0, 100];

/** @type {[string, number[], SeatIndex, number][]} */
const POSITIONS = [
  ["the button of a full table", SIX_HANDED, 0, 0],
  ["the first to act at a full table", SIX_HANDED, 3, 3],
  ["the cutoff of a full table", SIX_HANDED, 5, 5],
  ["the big blind behind an empty seat", FOUR_HANDED, 3, 2],
  ["the cutoff behind empty seats", FOUR_HANDED, 5, 5],
  ["the small blind when the button is dead", EMPTY_BUTTON, 1, 1],
  ["the player after the blinds when the button is dead", EMPTY_BUTTON, 3, 4],
];

describe("bot engine table positions", () => {
  for (const [who, stacks, seat, position] of POSITIONS) {
    it(`finds ${who}`, () => {
      const table = {
        numSeats: stacks.length,
        button: 0,
        initialStacks: stacks,
      };
      assert.equal(sixMaxPosition(/** @type {any} */ (table), seat), position);
    });
  }
});
