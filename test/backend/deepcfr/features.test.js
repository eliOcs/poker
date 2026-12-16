import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encodeState } from "../../../src/backend/deepcfr/features.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";

// Feature positions are the layout the trained policy network reads.
const ONE_PAIR = 8;
const HIGH_CARD = 7;
const STRAIGHT_DRAW_OUTS = 17;
const FLUSH_SUIT_BLOCKER = 205;
const NUT_FLUSH_DRAW = 206;
const SHORT_HANDED_TABLE = 213;

const BUTTON = 0;
const BIG_BLIND = 1;
/** @typedef {readonly [] | readonly [string, string, string] | readonly [string, string, string, string]} Board */

/** @type {Record<Board["length"], number>} */
const CALLS_BEFORE_BOARD = { 0: 0, 3: 2, 4: 4 };

/**
 * @param {number} seat
 * @param {readonly [string, string]} hole
 * @param {Board} board
 */
function encodeHeadsUp(seat, hole, board) {
  const { state } = reconstructStateFromRequest({
    id: 1,
    button: BUTTON,
    stacks: [10000, 10000, 0, 0, 0, 0],
    seat,
    hole,
    board,
    actions: Array.from({ length: CALLS_BEFORE_BOARD[board.length] }, () => ({
      type: "call",
    })),
  });
  return encodeState(state, computeLegalActions(state)).betFeatures;
}

describe("bot engine features", () => {
  it("marks a preflop pocket pair as one pair", () => {
    const features = encodeHeadsUp(BUTTON, ["7h", "7d"], []);

    assert.equal(features[ONE_PAIR], 1);
    assert.equal(features[HIGH_CARD], 0);
  });

  it("counts the ace that completes a wheel among straight draw outs", () => {
    const features = encodeHeadsUp(BIG_BLIND, ["2c", "3d"], ["4h", "5s", "Kc"]);

    assert.equal(features[STRAIGHT_DRAW_OUTS], 0.5);
  });

  for (const [hole, blocker] of /** @type {const} */ ([
    [["Kh", "2c"], 1],
    [["2h", "Kc"], 0.5],
    [["2c", "Kd"], 0],
  ])) {
    it(`grades ${hole.join(" ")} as a ${blocker} flush blocker on a monotone flop`, () => {
      const features = encodeHeadsUp(BIG_BLIND, hole, ["Ah", "9h", "4h"]);

      assert.equal(features[FLUSH_SUIT_BLOCKER], blocker);
    });
  }

  for (const [hole, board, nutDraw] of /** @type {const} */ ([
    [["Ah", "2c"], ["Kh", "9h", "4h"], 1],
    [["Qh", "2c"], ["Kh", "9h", "4h"], 0],
    [["Ac", "2c"], ["Kh", "9h", "4h", "3h"], 0],
  ])) {
    it(`marks ${hole.join(" ")} on ${board.join(" ")} as ${nutDraw ? "a" : "no"} nut flush draw`, () => {
      const features = encodeHeadsUp(BIG_BLIND, hole, board);

      assert.equal(features[NUT_FLUSH_DRAW], nutDraw);
    });
  }

  for (const [label, stacks, seat, actions, expected] of /** @type {const} */ ([
    ["heads-up", [10000, 10000, 0, 0, 0, 0], BUTTON, [], 1],
    ["4-handed", [10000, 10000, 10000, 10000, 0, 0], 3, [], 0.5],
    [
      "6-max folded to 2 live seats",
      [10000, 10000, 10000, 10000, 10000, 10000],
      1,
      [{ type: "fold" }, { type: "fold" }, { type: "fold" }, { type: "fold" }],
      0,
    ],
  ])) {
    it(`encodes dealt table size as ${expected} for ${label}`, () => {
      const { state } = reconstructStateFromRequest({
        id: 1,
        button: BUTTON,
        stacks: [...stacks],
        seat,
        hole: ["Ah", "Kd"],
        board: [],
        actions: [...actions],
      });
      const features = encodeState(
        state,
        computeLegalActions(state),
      ).betFeatures;

      assert.equal(features[SHORT_HANDED_TABLE], expected);
    });
  }
});
