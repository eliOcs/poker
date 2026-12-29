import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reconstructStateFromRequest } from "../../src/backend/deepcfr/request.js";
import { spotOf, summarize } from "../../scripts/pluribus/agreement.js";
import { decisionsOf } from "../../scripts/pluribus/decisions.js";

const HAND = `variant = 'NT'
blinds_or_straddles = [50, 100, 0, 0, 0, 0]
starting_stacks = [10000, 10000, 10000, 10000, 10000, 10000]
actions = ['d dh p1 2c8h', 'd dh p2 Kd4d', 'd dh p3 Qh9d', 'd dh p4 JhJc', 'd dh p5 Kh4c', 'd dh p6 As6d', 'p3 f', 'p4 f', 'p5 f', 'p6 cbr 210', 'p1 f', 'p2 cc', 'd db 3c9cQs', 'p2 cc', 'p6 cbr 235', 'p2 cbr 900', 'p6 cc', 'd db 7s', 'p2 cc', 'p6 cc', 'd db 5d', 'p2 cc', 'p6 cc', 'p2 sm Kd4d', 'p6 sm As6d']
players = ['Bill', 'Eddie', 'Joe', 'Budd', 'Gogo', 'Pluribus']
`;

/** @param {string} player */
function spotsOf(player) {
  return decisionsOf(HAND, player).map(({ request, action }) => {
    const { state } = reconstructStateFromRequest(request);
    return `${spotOf(state, request.seat)}: ${action.type}`;
  });
}

describe("Pluribus benchmark", () => {
  it("asks the engine for the player's decision with the cards and actions seen so far", () => {
    assert.deepEqual(decisionsOf(HAND, "Pluribus")[1], {
      request: {
        id: 0,
        button: 0,
        stacks: [10000, 10000, 10000, 10000, 10000, 10000],
        seat: 0,
        hole: ["As", "6d"],
        board: ["3c", "9c", "Qs"],
        actions: [
          { type: "fold" },
          { type: "fold" },
          { type: "fold" },
          { type: "raise", to: 210 },
          { type: "fold" },
          { type: "call" },
          { type: "call" },
        ],
      },
      action: { type: "raise", to: 235 },
    });
  });

  it("names the spots of the raiser and the caller", () => {
    assert.deepEqual(spotsOf("Pluribus"), [
      "preflop first in: raise",
      "flop raiser checked to: raise",
      "flop vs bet: call",
      "turn caller checked to: call",
      "river caller checked to: call",
    ]);
    assert.deepEqual(spotsOf("Eddie"), [
      "preflop big blind vs raise: call",
      "flop caller first: call",
      "flop vs bet: raise",
      "turn raiser first: call",
      "river raiser first: call",
    ]);
  });

  it("names the blinds' spots before the flop", () => {
    const limped = HAND.replace(
      /'p3 f'.*'p6 sm As6d'/,
      "'p3 f', 'p4 f', 'p5 f', 'p6 f', 'p1 cc', 'p2 cbr 300', 'p1 cbr 900', 'p2 f'",
    );
    const spots = ["Bill", "Eddie"].map((player) =>
      decisionsOf(limped, player).map(({ request }) =>
        spotOf(reconstructStateFromRequest(request).state, request.seat),
      ),
    );
    assert.deepEqual(spots, [
      ["preflop small blind first in", "preflop vs raise"],
      ["preflop vs limp", "preflop vs re-raise"],
    ]);
  });

  it("rejects hands with other stacks", () => {
    assert.throws(
      () => decisionsOf(HAND.replace("[10000", "[5000"), "Pluribus"),
      /100 big blinds/,
    );
  });

  it("scores agreement as our chance of their action", () => {
    const [flop, all] = summarize([
      {
        spot: "flop",
        theirs: "call",
        ours: [
          { type: "call", p: 0.5 },
          { type: "raise", to: 200, p: 0.25 },
          { type: "raise", to: 400, p: 0.25 },
        ],
      },
      { spot: "flop", theirs: "raise", ours: [{ type: "call", p: 1 }] },
    ]);
    assert.deepEqual(flop, {
      spot: "flop",
      count: 2,
      theirs: { fold: 0, call: 0.5, raise: 0.5 },
      ours: { fold: 0, call: 0.75, raise: 0.25 },
      agreement: 0.25,
    });
    assert.deepEqual(all, { ...flop, spot: "all" });
  });
});
