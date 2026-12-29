import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  refineRiverProbs,
  solveSubgameDcfrPolicy,
} from "../../../src/backend/deepcfr/river-search.js";
import {
  RIVER_PLAYERS_HU,
  buildRiverSubgameTree,
  identifyRiverSubgame,
} from "../../../src/backend/deepcfr/river-tree.js";
import {
  buildRiverCombos,
  estimateRiverEntryRanges,
} from "../../../src/backend/deepcfr/river-ranges.js";
import { evalRiverTerminal } from "../../../src/backend/deepcfr/river-terminals.js";
import { assumedPreflopRanges } from "./fixtures.js";
import { parseCard } from "../../../src/backend/deepcfr/cards.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";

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
  CALL,
  { type: "raise", to: 300 },
  ...Array.from({ length: 4 }, () => CALL),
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
const SMALL_PAIR = ["8c", "8d"];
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
  const info = identifyRiverSubgame(state);
  assert.ok(info);
  const ranges = assumedPreflopRanges(state, info.seats);
  const res = refineRiverProbs(state, legal, ranges);
  assert.ok(res, "the search refines the decision");
  return res.legal.map((action) => {
    const p = res.probs[action.actionId];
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

    it(`checks back a small pair that only better hands would call on a ${spot} river`, () => {
      const pair = refinedStrategy(
        riverDecision(BUTTON, SMALL_PAIR, BROADWAY_BOARD, [...actions]),
      );
      const nuts = refinedStrategy(
        riverDecision(BUTTON, ROYAL_FLUSH, ROYAL_BOARD, [...actions]),
      );

      assert.ok(
        betShare(pair) < betShare(nuts) - 0.15,
        `pair bet share ${betShare(pair)} vs nuts ${betShare(nuts)}`,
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
    const ranges = assumedPreflopRanges(state, [SMALL_BLIND, BUTTON]);
    const res = refineRiverProbs(state, legal, ranges);
    assert.ok(res, "the search refines the decision");

    const allIn = res.legal.find(
      (action) => action.kind === "raise" && action.raiseTo === 19800,
    );
    assert.ok(allIn, "all-in is legal");
    assert.ok(
      (res.probs[allIn.actionId] ?? 0) < 0.05,
      `all-in share ${res.probs[allIn.actionId]}`,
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

    const ranges = assumedPreflopRanges(state, [1, 2, BUTTON]);
    assert.equal(refineRiverProbs(state, legal, ranges), undefined);
  });

  it("extracts direct DCFR equilibrium or regret fallback from solveSubgameDcfrPolicy", () => {
    const combos = buildRiverCombos(
      [
        parseCard("As"),
        parseCard("Ks"),
        parseCard("Qs"),
        parseCard("Js"),
        parseCard("Ts"),
      ],
      [parseCard("2h"), parseCard("3d")],
    );
    /** @type {LegalAction[]} */
    const legal = [
      { kind: "fold", actionId: 0 },
      { kind: "checkCall", actionId: 1 },
    ];
    /** @returns {import("../../../src/backend/deepcfr/river-tree.js").DecisionNode} */
    const mkTarget = () => ({
      kind: "decision",
      player: 0,
      children: [
        { kind: "fold", arity: 2, winner: 1, contribs: [0, 0] },
        { kind: "showdown", arity: 2, contribs: [0, 0], effRemRatio: 0 },
      ],
      regrets: new Float32Array(2 * combos.count),
      stratSum: new Float32Array(2 * combos.count),
      isTarget: true,
    });
    const zeroR = new Float32Array(combos.count);
    const unitR = new Float32Array(combos.count).fill(1);

    // Zero villain reach -> undefined.
    const t0 = mkTarget();
    assert.equal(
      solveSubgameDcfrPolicy(t0, t0, [unitR, zeroR], combos, legal, {
        iters: 4,
        warmup: 1,
        players: RIVER_PLAYERS_HU,
        evalLeaf: (_n, _r, _p, out) => out.fill(0, 0, combos.count),
      }),
      undefined,
    );

    // Zero hero reach with positive villain reach -> stratSum is 0, falls back to positive regrets (picks action 1).
    const t1 = mkTarget();
    const pRegret = solveSubgameDcfrPolicy(
      t1,
      t1,
      [zeroR, unitR],
      combos,
      legal,
      {
        iters: 4,
        warmup: 1,
        players: RIVER_PLAYERS_HU,
        evalLeaf: (node, _r, _p, out) =>
          out.fill(node.kind === "showdown" ? 1 : 0, 0, combos.count),
      },
    );
    assert.ok(pRegret !== undefined);
    assert.equal(pRegret.probs[1], 1);
    assert.equal(pRegret.probs[0], 0);

    // Zero hero reach with tied leaf values -> stratSum=0 and regrets=0 -> undefined.
    const t2 = mkTarget();
    assert.equal(
      solveSubgameDcfrPolicy(t2, t2, [zeroR, unitR], combos, legal, {
        iters: 4,
        warmup: 1,
        players: RIVER_PLAYERS_HU,
        evalLeaf: (_n, _r, _p, out) => out.fill(0, 0, combos.count),
      }),
      undefined,
    );
  });

  it("matches alternating DCFR equilibrium when evaluating both players simultaneously via evalBoth", () => {
    const state = riverDecision(BUTTON, ROYAL_FLUSH, ROYAL_BOARD, [
      ...HEADS_UP_CHECKED_TO_BUTTON,
    ]);
    const info = identifyRiverSubgame(state);
    assert.ok(info);
    const legal = computeLegalActions(state);
    const combos = buildRiverCombos(state.board, state.hole[info.actingSeat]);
    const reaches = estimateRiverEntryRanges(
      state,
      combos,
      info.seats,
      assumedPreflopRanges(state, info.seats),
    );
    const { root, targetNode } = buildRiverSubgameTree(state, info, legal);
    const sim = solveSubgameDcfrPolicy(
      root,
      targetNode,
      reaches,
      combos,
      legal,
      {
        iters: 128,
        warmup: 32,
        players: RIVER_PLAYERS_HU,
        evalBoth: (n, r, out0, out1) => {
          evalRiverTerminal(out0, n, r, 0, combos);
          evalRiverTerminal(out1, n, r, 1, combos);
        },
      },
    );
    assert.ok(sim);
    const simBet = sim.legal
      .filter((a) => a.kind === "raise")
      .reduce((s, a) => s + (sim.probs[a.actionId] ?? 0), 0);
    assert.ok(simBet > 0.9, `simultaneous royal flush bet share ${simBet}`);
  });
});
