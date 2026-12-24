import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  buildRiverSubgameTree,
  identifyFlopSubgame,
  identifyRiverSubgame,
  identifyTurnSubgame,
} from "../../../src/backend/deepcfr/river-tree.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";

/** @typedef {import("../../../src/backend/deepcfr/river-tree.js").RiverNode} RiverNode */

const CALL = { type: "call" };
const FOLD = { type: "fold" };
const OPEN = { type: "raise", to: 250 };
const DEEP = 20000;
const HEADS_UP = [DEEP, DEEP, 0, 0, 0, 0];
const SIX_MAX = [DEEP, DEEP, DEEP, DEEP, DEEP, DEEP];

/** @param {RiverNode | undefined} node */
function childrenOf(node) {
  assert.ok(node?.kind === "decision");
  return node.children;
}

/** @param {RiverNode | undefined} node */
function stackBehindRatio(node) {
  assert.ok(node?.kind === "showdown" && node.arity === 2);
  return node.effRemRatio;
}

/**
 * @param {typeof identifyFlopSubgame | typeof identifyTurnSubgame | typeof identifyRiverSubgame} identify
 * @param {string[]} board
 * @param {unknown[]} actions
 * @param {number[]} stacks
 */
function responsesToFirstBet(identify, board, actions, stacks) {
  const { state } = reconstructStateFromRequest({
    id: 1,
    button: 0,
    seat: 1,
    hole: ["As", "Ad"],
    stacks,
    board,
    actions,
  });
  const info = identify(state);
  assert.ok(info);
  const legal = computeLegalActions(state);
  const { root } = buildRiverSubgameTree(state, info, legal);
  return childrenOf(root.children[legal.findIndex((a) => a.kind === "raise")]);
}

describe("bot engine subgame tree off the observed path", () => {
  for (const [street, identify, board, checks] of /** @type {const} */ ([
    ["flop", identifyFlopSubgame, ["Kh", "9s", "4d"], []],
    ["turn", identifyTurnSubgame, ["Kh", "9s", "4d", "2c"], [CALL, CALL]],
  ])) {
    it(`lets a deep heads-up ${street} bet be raised once, all-in or not`, () => {
      const responses = responsesToFirstBet(
        identify,
        [...board],
        [OPEN, CALL, ...checks],
        HEADS_UP,
      );
      assert.equal(responses.length, 4);
      const [, , raise, allIn] = responses;
      const [, callRaise, ...reraises] = childrenOf(raise);
      assert.ok(stackBehindRatio(callRaise) > 0);
      assert.deepEqual(reraises, []);
      assert.equal(stackBehindRatio(childrenOf(allIn)[1]), 0);
    });
  }

  it("only lets a three-way river bet be folded to or called", () => {
    const responses = responsesToFirstBet(
      identifyRiverSubgame,
      ["Kh", "9s", "4d", "2c", "7h"],
      [FOLD, FOLD, FOLD, OPEN, CALL, CALL, ...Array(6).fill(CALL)],
      SIX_MAX,
    );
    assert.equal(responses.length, 2);
  });
});
