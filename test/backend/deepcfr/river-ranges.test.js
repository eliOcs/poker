import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { at } from "../../../src/backend/deepcfr/at.js";
import { parseCard } from "../../../src/backend/deepcfr/cards.js";
import {
  buildHandState,
  reconstructStateFromRequest,
} from "../../../src/backend/deepcfr/request.js";
import { assumedPreflopRanges } from "./fixtures.js";
import {
  buildRiverCombos,
  enumerateCombosForBoard,
  estimateRiverEntryRanges,
  estimateSeatRange,
} from "../../../src/backend/deepcfr/river-ranges.js";

/**
 * @typedef {import("../../../src/backend/bot-engine.js").EngineAction} EngineAction
 * @typedef {import("../../../src/backend/poker/types.js").Cents} Cents
 */

const UTG = 3;
const HIJACK = 4;
const CUTOFF = 5;
/** @type {EngineAction} */
const CALL = { type: "call" };
/** @type {EngineAction} */
const FOLD = { type: "fold" };
/**
 * @param {Cents} to
 * @returns {EngineAction}
 */
const raise = (to) => ({ type: "raise", to });
const THREE_BET = [raise(250), raise(750), FOLD, FOLD, FOLD, FOLD];

/**
 * @param {EngineAction[]} preflop
 * @returns {(seat: typeof UTG | typeof HIJACK, hand: string) => number}
 */
function riverWeightsCheckedDownAfter(preflop) {
  const { state } = reconstructStateFromRequest({
    id: 1,
    button: 0,
    stacks: [20000, 20000, 20000, 20000, 20000, 20000],
    seat: UTG,
    hole: ["Qc", "Qd"],
    board: ["2c", "8d", "Jh", "Ks", "3d"],
    actions: [...preflop, CALL, CALL, CALL, CALL],
  });
  const combos = buildRiverCombos(state.board, state.hole[UTG]);
  const ranges = estimateRiverEntryRanges(
    state,
    combos,
    [UTG, HIJACK],
    assumedPreflopRanges(state, [UTG, HIJACK]),
  );
  return (seat, hand) => {
    const [low, high] = [hand.slice(0, 2), hand.slice(2)]
      .map(parseCard)
      .sort((a, b) => a - b);
    const index = combos.c0.findIndex(
      (card, i) => card === low && combos.c1[i] === high,
    );
    return /** @type {number} */ (ranges[seat === UTG ? 0 : 1][index]);
  };
}

describe("bot engine river entry ranges", () => {
  it("keeps weak hands in the range of a big blind who sits past an empty seat", () => {
    /** @param {number[]} stacks @param {2 | 3} bigBlind */
    const lowCardShareOfRange = (stacks, bigBlind) => {
      const state = buildHandState({
        button: 0,
        stacks,
        board: ["2c", "8d", "Jh"].map(parseCard),
        blocked: ["Qc", "Qd"].map(parseCard),
        actions: [{ kind: "fold" }, { kind: "call" }, { kind: "call" }],
      });
      const combos = enumerateCombosForBoard(state.board.slice(0, 3));
      const range = estimateSeatRange(state, combos, bigBlind, 1e-4);
      return range.reduce(
        (sum, weight, i) =>
          Math.max(at(combos.c0, i) >> 2, at(combos.c1, i) >> 2) < 6
            ? sum + weight
            : sum,
        0,
      );
    };
    const expected = lowCardShareOfRange([9000, 9000, 9000, 0, 0, 0], 2);
    const actual = lowCardShareOfRange([9000, 9000, 0, 9000, 0, 0], 3);
    // The range net still sees which seat this is, so the ranges are not equal.
    assert.ok(Math.abs(actual - expected) < 0.03);
  });

  it("reads a cutoff open the same at a full ring as six-handed", () => {
    /** @param {6 | 9} players @param {5 | 8} cutoff */
    const cutoffRange = (players, cutoff) => {
      const { state } = reconstructStateFromRequest({
        id: 1,
        button: 0,
        stacks: Array.from({ length: players }, () => 20000),
        seat: 2,
        hole: ["Qc", "Qd"],
        board: ["2c", "8d", "Jh"],
        actions: [
          ...Array.from({ length: players - 4 }, () => FOLD),
          raise(250),
          FOLD,
          FOLD,
          CALL,
        ],
      });
      const combos = enumerateCombosForBoard(state.board.slice(0, 3));
      return estimateSeatRange(state, combos, cutoff, 1e-4);
    };

    assert.deepEqual(cutoffRange(9, 8), cutoffRange(6, 5));
  });

  it("leaves a 4-bettor's range mostly value", () => {
    const weight = riverWeightsCheckedDownAfter([
      ...THREE_BET,
      raise(2000),
      CALL,
    ]);

    assert.ok(weight(UTG, "AhAc") > 4 * weight(UTG, "As5s"));
  });

  it("narrows a caller's range to strong hands as the raise they call grows", () => {
    const callsThreeBet = riverWeightsCheckedDownAfter([...THREE_BET, CALL]);
    const callsFourBet = riverWeightsCheckedDownAfter([
      ...THREE_BET,
      raise(2000),
      CALL,
    ]);
    const callsFiveBet = riverWeightsCheckedDownAfter([
      ...THREE_BET,
      raise(2000),
      raise(5000),
      CALL,
    ]);

    assert.ok(callsThreeBet(UTG, "AhAc") < callsFourBet(HIJACK, "AhAc"));
    assert.ok(callsFourBet(HIJACK, "AhAc") < callsFiveBet(UTG, "AhAc"));
  });

  it("refuses distilled ranges that calls between raises past the cap collapsed to zero", () => {
    const flopWar = Array.from({ length: 4000 }, (_, i) => [
      raise(100 * (i + 1)),
      CALL,
    ]).flat();
    const { state } = reconstructStateFromRequest({
      id: 1,
      button: 0,
      stacks: [0, 0, 0, 2 ** 50, 2 ** 50, 2 ** 50],
      seat: UTG,
      hole: ["2h", "3d"],
      board: ["2c", "7d", "9h", "Js", "Kc"],
      actions: [CALL, CALL, CALL, ...flopWar, CALL, CALL, CALL, CALL],
    });
    const combos = buildRiverCombos(state.board, state.hole[UTG]);

    assert.throws(
      () =>
        estimateRiverEntryRanges(
          state,
          combos,
          [UTG, HIJACK, CUTOFF],
          assumedPreflopRanges(state, [UTG, HIJACK, CUTOFF]),
        ),
      /Distilled river range collapsed to zero/,
    );
  });

  it("refuses a player who brought no hand at all to the flop", () => {
    const { state } = reconstructStateFromRequest({
      id: 1,
      button: 0,
      stacks: [0, 0, 0, 20000, 20000, 0],
      seat: UTG,
      hole: ["2h", "3d"],
      board: ["As", "Ks", "Qs", "Js", "Ts"],
      actions: [CALL, CALL, CALL, CALL, CALL, CALL],
    });
    const combos = buildRiverCombos(state.board, state.hole[UTG]);
    const nobody = /** @type {const} */ ([
      new Float32Array(169).fill(1),
      new Float32Array(169),
    ]);

    assert.throws(
      () => estimateRiverEntryRanges(state, combos, [UTG, HIJACK], nobody),
      /River range weights collapsed to zero/,
    );
  });
});
