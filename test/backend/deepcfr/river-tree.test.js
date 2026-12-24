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

/** @param {RiverNode} node */
function firstBetPotRatio(node) {
  const [fold] = childrenOf(node);
  assert.ok(fold.kind === "fold");
  return fold.contribs[0];
}

/** @param {number} betTo @param {number} stack */
function turnBetsWithObserved(betTo, stack) {
  const { state } = reconstructStateFromRequest({
    id: 1,
    button: 0,
    seat: 0,
    hole: ["As", "Ad"],
    stacks: [stack, stack, 0, 0, 0, 0],
    board: ["Kh", "9s", "4d", "2c"],
    actions: [OPEN, CALL, CALL, CALL, { type: "raise", to: betTo }],
  });
  const info = identifyTurnSubgame(state);
  assert.ok(info);
  const { root } = buildRiverSubgameTree(
    state,
    info,
    computeLegalActions(state),
  );
  const [, ...bets] = root.children;
  return bets.map((bet) => Math.round(firstBetPotRatio(bet) * info.pot0));
}

describe("bot engine subgame tree on the observed path", () => {
  const ALL_IN = DEEP - 250;
  for (const { name, betTo, expected } of [
    {
      name: "keeps the default sizes when the observed bet is one of them",
      betTo: 425,
      expected: [200, 425, 750, ALL_IN],
    },
    {
      name: "replaces the nearest default size with a similar observed bet",
      betTo: 465,
      expected: [200, 465, 750, ALL_IN],
    },
    {
      name: "replaces the 0.4x pot size with a half-pot bet rounded up",
      betTo: 252,
      expected: [252, 425, 750, ALL_IN],
    },
    {
      name: "adds an observed bet far from every default size",
      betTo: 1500,
      expected: [200, 425, 750, 1500, ALL_IN],
    },
    {
      name: "keeps the all-in next to a similar observed bet",
      betTo: ALL_IN - 250,
      expected: [200, 425, 750, ALL_IN - 250, ALL_IN],
    },
  ]) {
    it(name, () => {
      assert.deepEqual(turnBetsWithObserved(betTo, DEEP), expected);
    });
  }

  it("adds an observed bet when all-in is the only default size", () => {
    assert.deepEqual(turnBetsWithObserved(120, 450), [120, 200]);
  });
});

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
