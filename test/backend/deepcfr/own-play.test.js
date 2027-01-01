import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  recallOwnPlay,
  rememberDecision,
} from "../../../src/backend/deepcfr/own-play.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";

const FLOP_ACTIONS = [
  { type: "raise", to: 250 },
  { type: "call" },
  { type: "call" },
];

/** @param {string} hole @param {string} board @param {unknown[]} actions */
function deal(hole, board, actions) {
  return reconstructStateFromRequest({
    id: 1,
    button: 0,
    seat: actions.length === FLOP_ACTIONS.length ? 0 : 1,
    stacks: [10000, 10000, 0, 0, 0, 0],
    hole: hole.split(" "),
    board: board.split(" "),
    actions,
  });
}

/** @typedef {import("../../../src/backend/deepcfr/own-play.js").Decide} Decide */

describe("bot engine memory of its own play", () => {
  const { state: turn } = deal("As Ad", "Kh 9s 4d 2c", [
    ...FLOP_ACTIONS,
    { type: "raise", to: 330 },
    { type: "call" },
  ]);

  it("tells how each hand would have taken an earlier action", () => {
    /** @type {Decide} */
    const decide = (state) => {
      assert.equal(state.street, 1);
      assert.equal(state.history.length, FLOP_ACTIONS.length);
      return {
        probs: Float32Array.of(),
        legal: [
          { kind: "checkCall", actionId: 1 },
          { kind: "raise", actionId: 3, raiseTo: 250 },
          { kind: "raise", actionId: 5, raiseTo: 500 },
        ],
        handPlay: Float32Array.of(1, 0, 0, 0.75, 0, 0.25),
      };
    };
    const weights = recallOwnPlay(decide)(turn, 1, 1);
    const near = Array.from(weights ?? [], (w) => Math.round(w * 1e4) / 1e4);
    assert.deepEqual(near, [0.0033, 0.7458]);
  });

  it("does not know actions that the search never chose from", () => {
    const passive = /** @type {const} */ ([{ kind: "checkCall", actionId: 1 }]);
    const handPlay = Float32Array.of(1, 1);
    /** @type {Decide[]} */
    const decisions = [
      () => undefined,
      () => ({ probs: Float32Array.of(), legal: [...passive], handPlay }),
    ];
    for (const decide of decisions) {
      assert.equal(recallOwnPlay(decide)(turn, 1, 1), undefined);
    }
  });

  it("solves a decision again only for other cards or prizes", () => {
    let solves = 0;
    /** @param {ReturnType<typeof deal>} spot */
    const remember = ({ state, stakes }) =>
      rememberDecision(state, stakes, () => {
        solves += 1;
        return undefined;
      });
    const aces = deal("As Ad", "Kh 9s 4d", FLOP_ACTIONS);
    for (const spot of [aces, aces, deal("As Ad", "Kh 9s 4d", FLOP_ACTIONS)]) {
      remember(spot);
    }
    assert.equal(solves, 1);
    remember(deal("Qs Qd", "Kh 9s 4d", FLOP_ACTIONS));
    remember({
      ...aces,
      stakes: {
        ...aces.stakes,
        pressure: aces.stakes.pressure.map(() => ({ loss: 1, gain: 0.5 })),
      },
    });
    assert.equal(solves, 3);
  });
});
