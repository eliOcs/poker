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
 * @typedef {import("../../../src/backend/deepcfr/state.js").SeatIndex} SeatIndex
 * @typedef {import("../../../src/backend/deepcfr/state.js").LegalAction} LegalAction
 * @typedef {import("../../../src/backend/poker/types.js").Cents} Cents
 */

/** @type {EngineAction} */
const CALL = { type: "call" };
/** @type {EngineAction} */
const FOLD = { type: "fold" };
/** @type {EngineAction} */
const BUTTON_OPENS = { type: "raise", to: 250 };
const BUTTON = 0;
const SMALL_BLIND = 1;
const CHECKS_ON_FLOP_AND_TURN_HEADS_UP = [CALL, CALL, CALL, CALL];
const CHECKS_ON_FLOP_AND_TURN_THREE_WAY = [CALL, CALL, CALL, CALL, CALL, CALL];
/** @type {EngineAction[]} */
const HEADS_UP_CHECKED_TO_BUTTON = [
  FOLD,
  FOLD,
  FOLD,
  BUTTON_OPENS,
  FOLD,
  CALL,
  ...CHECKS_ON_FLOP_AND_TURN_HEADS_UP,
  CALL,
];
/** @type {EngineAction[]} */
const THREE_WAY_TO_SMALL_BLIND = [
  FOLD,
  FOLD,
  FOLD,
  BUTTON_OPENS,
  CALL,
  CALL,
  ...CHECKS_ON_FLOP_AND_TURN_THREE_WAY,
];
/** @type {EngineAction[]} */
const THREE_WAY_CHECKED_TO_BUTTON = [...THREE_WAY_TO_SMALL_BLIND, CALL, CALL];
/** @type {[Card, Card]} */
const ROYAL_FLUSH = ["As", "Ks"];
/** @type {[Card, Card, Card, Card, Card]} */
const ROYAL_BOARD = ["Qs", "Js", "Ts", "2c", "3d"];
/** @type {[Card, Card]} */
const SEVEN_HIGH = ["7c", "2d"];
/** @type {[Card, Card, Card, Card, Card]} */
const BROADWAY_BOARD = ["As", "Ks", "Qs", "Jc", "9h"];

/**
 * @param {SeatIndex} seat
 * @param {[Card, Card]} hole
 * @param {[Card, Card, Card, Card, Card]} board
 * @param {EngineAction[]} actions
 * @param {Cents} [buttonStack]
 */
function riverDecision(seat, hole, board, actions, buttonStack = 10000) {
  return reconstructStateFromRequest({
    id: 1,
    button: BUTTON,
    stacks: [buttonStack, 10000, 10000, 10000, 10000, 10000],
    seat,
    hole,
    board,
    actions,
  }).state;
}

/** @param {import("../../../src/backend/deepcfr/state.js").NLHEState} state */
function refinedStrategy(state) {
  const legal = computeLegalActions(state);
  const uniform = new Float32Array(NUM_ACTIONS);
  for (const action of legal) uniform[action.actionId] = 1 / legal.length;
  const probs = refineRiverProbs(state, legal, uniform);
  assert.ok(probs, "the search refines the decision");
  return legal.map((action) => {
    const p = probs[action.actionId];
    assert.ok(p !== undefined);
    return { kind: action.kind, p };
  });
}

/** @param {{ kind: LegalAction["kind"], p: number }[]} strategy */
function betShare(strategy) {
  return strategy
    .filter((choice) => choice.kind === "raise")
    .reduce((sum, choice) => sum + choice.p, 0);
}

describe("bot engine river search", () => {
  for (const [spot, actions] of /** @type {const} */ ([
    ["heads-up", HEADS_UP_CHECKED_TO_BUTTON],
    ["three-way", THREE_WAY_CHECKED_TO_BUTTON],
  ])) {
    it(`bets the nuts when checked to on a ${spot} river`, () => {
      const strategy = refinedStrategy(
        riverDecision(BUTTON, ROYAL_FLUSH, ROYAL_BOARD, [...actions]),
      );

      assert.ok(betShare(strategy) > 0.9, `bet share ${betShare(strategy)}`);
    });

    it(`checks air back more often than the nuts on a ${spot} river`, () => {
      const air = refinedStrategy(
        riverDecision(BUTTON, SEVEN_HIGH, BROADWAY_BOARD, [...actions]),
      );
      const nuts = refinedStrategy(
        riverDecision(BUTTON, ROYAL_FLUSH, ROYAL_BOARD, [...actions]),
      );

      assert.ok(
        betShare(air) < betShare(nuts) - 0.15,
        `air bet share ${betShare(air)} vs nuts ${betShare(nuts)}`,
      );
    });
  }

  it("leads the nuts into a short-stacked button more than into deep stacks", () => {
    const leadShare = (/** @type {Cents} */ buttonStack) =>
      betShare(
        refinedStrategy(
          riverDecision(
            SMALL_BLIND,
            ROYAL_FLUSH,
            ROYAL_BOARD,
            THREE_WAY_TO_SMALL_BLIND,
            buttonStack,
          ),
        ),
      );

    assert.ok(leadShare(600) > leadShare(10000));
  });

  it("avoids deep-SPR all-in shoves with a weak flush facing a river bet", () => {
    const state = reconstructStateFromRequest({
      id: 1,
      button: BUTTON,
      stacks: [20000, 20000, 0, 0, 0, 0],
      seat: SMALL_BLIND,
      hole: ["4d", "3d"],
      board: ["Td", "8d", "3c", "Kh", "2d"],
      actions: [
        { type: "raise", to: 200 },
        CALL,
        ...CHECKS_ON_FLOP_AND_TURN_HEADS_UP,
        CALL,
        { type: "raise", to: 200 },
      ],
    }).state;
    const legal = computeLegalActions(state);
    const uniform = new Float32Array(NUM_ACTIONS);
    for (const action of legal) uniform[action.actionId] = 1 / legal.length;
    const probs = refineRiverProbs(state, legal, uniform);
    assert.ok(probs, "the search refines the decision");

    const allIn = legal.find(
      (action) => action.kind === "raise" && action.raiseTo === 19800,
    );
    assert.ok(allIn, "all-in is legal");
    assert.ok(
      (probs[allIn.actionId] ?? 0) < 0.05,
      `all-in share ${probs[allIn.actionId]}`,
    );
  });

  it("leaves a river to the blueprint when no villain would play to it", () => {
    const state = reconstructStateFromRequest({
      id: 1,
      button: BUTTON,
      stacks: [350, 350, 350, 10000, 10000, 10000],
      seat: BUTTON,
      hole: ["2h", "3d"],
      board: ["As", "Ks", "Qs", "Js", "Ts"],
      actions: [...THREE_WAY_TO_SMALL_BLIND, { type: "raise", to: 100 }, FOLD],
    }).state;
    const legal = computeLegalActions(state);

    assert.equal(
      refineRiverProbs(state, legal, new Float32Array(NUM_ACTIONS)),
      undefined,
    );
  });
});
