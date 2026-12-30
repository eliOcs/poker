import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ALL_CARD_IDS,
  evaluateHand5to7,
  parseCard,
} from "../../../src/backend/deepcfr/cards.js";
import { computeHandStrengthPct } from "../../../src/backend/deepcfr/hand-strength.js";

/** @typedef {import("../../../src/backend/deepcfr/cards.js").CardId} CardId */

/** @param {readonly CardId[]} hole @param {readonly CardId[]} board */
function strengthByDealingEveryOpponent(hole, board) {
  const left = ALL_CARD_IDS.filter((c) => ![...hole, ...board].includes(c));
  const hero = evaluateHand5to7([...hole, ...board]);
  const results = left.flatMap((a, i) =>
    left.slice(i + 1).map((b) => {
      const villain = evaluateHand5to7([a, b, ...board]);
      return hero > villain ? 1 : hero === villain ? 0.5 : 0;
    }),
  );
  return results.reduce((sum, x) => sum + x, 0) / results.length;
}

describe("bot engine hand strength", () => {
  for (const [hole, board] of /** @type {const} */ ([
    ["As Ad", "Kh 9s 4d"],
    ["9c 2d", "Kh 9s 4d"],
    ["7c 6c", "8c 9c Td 2s"],
    ["3c 2d", "Ah Kh Qh Jh Th"],
  ])) {
    it(`counts the opponents ${hole} beats on ${board}, ties as half`, () => {
      const [h0, h1] = hole.split(" ").map(parseCard);
      assert.ok(h0 !== undefined && h1 !== undefined);
      const cards = board.split(" ").map(parseCard);
      assert.equal(
        computeHandStrengthPct([h0, h1], cards),
        strengthByDealingEveryOpponent([h0, h1], cards),
      );
    });
  }
});
