import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import { refineRiverProbs } from "../../../src/backend/deepcfr/river-search.js";
import {
  NUM_ACTIONS,
  computeLegalActions,
} from "../../../src/backend/deepcfr/state.js";

/**
 * @typedef {import("../../../src/backend/bot-engine.js").EngineAction} EngineAction
 * @typedef {import("../../../src/backend/poker/deck.js").Card} Card
 */

/** @type {EngineAction} */
const CALL = { type: "call" };
/** @type {EngineAction} */
const FOLD = { type: "fold" };
const BUTTON = 0;
/** @type {EngineAction[]} */
const BUTTON_OPENS_BIG_BLIND_CALLS = [
  FOLD,
  FOLD,
  FOLD,
  { type: "raise", to: 250 },
  FOLD,
  CALL,
];
const CHECKED_TO_THE_BUTTON_ON_THE_RIVER = [CALL, CALL, CALL, CALL, CALL];

/**
 * @param {[Card, Card]} hole
 * @param {[Card, Card, Card, Card, Card]} board
 */
function checkedToButtonOnRiver(hole, board) {
  const { state } = reconstructStateFromRequest({
    id: 1,
    button: BUTTON,
    stacks: [10000, 10000, 10000, 10000, 10000, 10000],
    seat: BUTTON,
    hole,
    board,
    actions: [
      ...BUTTON_OPENS_BIG_BLIND_CALLS,
      ...CHECKED_TO_THE_BUTTON_ON_THE_RIVER,
    ],
  });
  const legal = computeLegalActions(state);
  const uniform = new Float32Array(NUM_ACTIONS);
  for (const action of legal) uniform[action.actionId] = 1 / legal.length;
  const probs = refineRiverProbs(state, legal, uniform);
  assert.ok(probs, "the search refines the decision");
  return legal
    .filter((action) => action.kind === "raise")
    .reduce((sum, action) => {
      const p = probs[action.actionId];
      assert.ok(p !== undefined);
      return sum + p;
    }, 0);
}

describe("bot engine river search", () => {
  it("bets the nuts when checked to on the river", () => {
    const betShare = checkedToButtonOnRiver(
      ["As", "Ks"],
      ["Qs", "Js", "Ts", "2c", "3d"],
    );

    assert.ok(betShare > 0.9, `bet share ${betShare}`);
  });

  it("checks air back more often than the nuts", () => {
    const betShare = checkedToButtonOnRiver(
      ["7c", "2d"],
      ["As", "Ks", "Qs", "Jc", "9h"],
    );

    assert.ok(betShare < 0.6, `bet share ${betShare}`);
  });
});
