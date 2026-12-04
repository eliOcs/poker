import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateHand5to7,
  parseCard,
} from "../../../src/backend/deepcfr/cards.js";

/** @param {string} cards */
function score(cards) {
  return evaluateHand5to7(cards.split(" ").map(parseCard));
}

describe("bot engine hand scores", () => {
  it("ranks a straight flush above four of a kind", () => {
    assert.ok(score("9h 8h 7h 6h 5h 9c 9d") > score("9s 9c 9d 9h Ac Ad 2c"));
  });

  it("breaks two pair ties on the kicker", () => {
    assert.ok(score("Kh Kd 7c 7s Ah") > score("Ks Kc 7h 7d Qh"));
  });
});
