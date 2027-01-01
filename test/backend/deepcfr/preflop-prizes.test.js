import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  priceFlop,
  prizesBetween,
} from "../../../src/backend/deepcfr/preflop-prizes.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";

const FOLD = { type: "fold" };
const PLAYERS = /** @type {const} */ ([1, 2]);

/** Blind against blind at a table of four with 20 BB each. @param {number[]} prizes */
function blindsFor(prizes) {
  const tournament = { prizes, others: [] };
  const { state } = reconstructStateFromRequest({
    ...{ id: 1, button: 0, seat: 1, hole: ["As", "Ad"], board: [] },
    stacks: [2000, 2000, 2000, 2000, 0, 0],
    actions: [FOLD, FOLD],
    tournament,
  });
  return prizesBetween(state, PLAYERS, tournament);
}

/** The share of the pot that makes seeing a flop as good as folding. @param {number[]} prizes @param {number} behind */
function shareNeeded(prizes, behind) {
  const worth = blindsFor(prizes);
  const { win, lose } = priceFlop(worth, 0, { paid: 5, pot: 10, behind });
  const [folded] = worth(1, 1, 5);
  return (folded - lose) / (win - lose);
}

describe("prizes of the last two players before the flop", () => {
  it("are the chips they win when only first place pays", () => {
    const [won, lost] = blindsFor([1])(0, 8, 5);

    assert.ok(Math.abs(won - 5) < 0.01, `${won}`);
    assert.ok(Math.abs(lost + 5) < 0.01, `${lost}`);
  });

  it("make a lost stack cost more than a won one brings on the bubble", () => {
    const [won, lost] = blindsFor([0.5, 0.3, 0.2])(0, 20, 20);

    assert.ok(won < 0.8 * -lost, `${won} vs ${lost}`);
  });

  it("ask for more of the pot when there is more to bet after the flop", () => {
    const bubble = [0.5, 0.3, 0.2];

    assert.ok(shareNeeded(bubble, 15) > shareNeeded(bubble, 0) + 0.01);
    assert.ok(
      shareNeeded(bubble, 15) > shareNeeded([1], 15) + 0.01,
      "prizes cost nothing",
    );
  });
});
