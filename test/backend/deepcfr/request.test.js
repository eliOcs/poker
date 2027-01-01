import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  applyConcreteActionInPlace,
  computeLegalActions,
} from "../../../src/backend/deepcfr/state.js";

function openingRequest() {
  return {
    id: 1,
    button: 0,
    stacks: [10000, 10000, 10000, 10000, 10000, 10000],
    seat: 3,
    hole: ["Ah", "Kd"],
    board: [],
    actions: [],
  };
}

/** @param {number} count */
function calls(count) {
  return Array.from({ length: count }, () => ({ type: "call" }));
}

/** @param {number} count */
function folds(count) {
  return Array.from({ length: count }, () => ({ type: "fold" }));
}

/**
 * Seats only the button and the big blind, so the button posts the small blind.
 * @param {any} request
 * @param {object[]} actions
 * @param {[number, number]} [stacks]
 */
function headsUp(request, actions, [button, bigBlind] = [10000, 10000]) {
  request.stacks = [button, bigBlind, 0, 0, 0, 0];
  request.seat = 0;
  request.actions = actions;
}

/** @type {[string, (request: any) => void, RegExp][]} */
const REFUSED = [
  [
    "an id that is not a number",
    (r) => (r.id = "1"),
    /id must be a safe integer/,
  ],
  [
    "a tournament without prizes",
    (r) => (r.tournament = null),
    /tournament must list prizes and others/,
  ],
  [
    "prizes that rise",
    (r) => (r.tournament = { prizes: [0.5, 0.2, 0.3], others: [] }),
    /prizes must fall/,
  ],
  [
    "a tournament with nothing to win",
    (r) => (r.tournament = { prizes: [0.5, 0.5], others: [] }),
    /prizes must fall/,
  ],
  [
    "a busted player at another table",
    (r) => (r.tournament = { prizes: [1], others: [0] }),
    /other stacks must be positive/,
  ],
  ["five stacks", (r) => r.stacks.pop(), /expected 6 or 9 stacks/],
  ["a negative stack", (r) => (r.stacks[0] = -1), /non-negative/],
  [
    "a fractional stack",
    (r) => (r.stacks[0] = 1.5),
    /stack must be a safe integer/,
  ],
  ["a button off the table", (r) => (r.button = 6), /button out of range/],
  [
    "one hole card",
    (r) => r.hole.pop(),
    /hole must be a list of 2 card strings/,
  ],
  [
    "hole cards that are not text",
    (r) => (r.hole = [1, 2]),
    /hole must be a list/,
  ],
  [
    "a board card that is not text",
    (r) => (r.board = [5]),
    /board must be a list of card strings/,
  ],
  [
    "a two-card board",
    (r) => (r.board = ["2c", "3d"]),
    /invalid board length: 2/,
  ],
  [
    "a card both in hand and on the board",
    (r) => (r.board = ["Ah", "2c", "3d"]),
    /duplicate card/,
  ],
  [
    "actions that are not a list",
    (r) => (r.actions = {}),
    /actions must be a list/,
  ],
  [
    "an action that is not an object",
    (r) => (r.actions = ["fold"]),
    /action must be an object/,
  ],
  [
    "a raise to nothing",
    (r) => (r.actions = [{ type: "raise", to: 0 }]),
    /raise.to must be positive/,
  ],
  [
    "an unknown action",
    (r) => (r.actions = [{ type: "limp" }]),
    /unknown action type: limp/,
  ],
  [
    "a hand that is already over",
    (r) => (r.actions = Array.from({ length: 5 }, () => ({ type: "fold" }))),
    /replayed hand is terminal/,
  ],
  ["a seat that is not to act", (r) => (r.seat = 4), /expected seat 4 to act/],
  [
    "a table with one stack",
    (r) => (r.stacks = [10000, 0, 0, 0, 0, 0]),
    /at least 2 players/,
  ],
  [
    "a fold facing no bet",
    (r) => (r.actions = [...calls(5), { type: "fold" }]),
    /seat 2 cannot fold/,
  ],
  [
    "a card that does not exist",
    (r) => (r.hole = ["Zz", "Kd"]),
    /Invalid card string: Zz/,
  ],
  [
    "a card of three characters",
    (r) => (r.hole = ["Ahh", "Kd"]),
    /Invalid card string: Ahh/,
  ],
  [
    "a raise short of the minimum",
    (r) => (r.actions = [{ type: "raise", to: 150 }]),
    /illegal raise to 150/,
  ],
  [
    "a raise past the stack",
    (r) => (r.actions = [{ type: "raise", to: 20000 }]),
    /illegal raise to 20000/,
  ],
  [
    "a raise after a short all-in that did not reopen the betting",
    (r) => {
      r.stacks[4] = 150;
      r.actions = [
        { type: "call" },
        { type: "raise", to: 150 },
        ...folds(3),
        { type: "call" },
        { type: "raise", to: 400 },
      ];
    },
    /seat 3 cannot raise/,
  ],
  [
    "an action after the hand is over",
    (r) => (r.actions = folds(6)),
    /terminal hand/,
  ],
  [
    "a hand played to the end of the river",
    (r) => headsUp(r, calls(8)),
    /replayed hand is terminal/,
  ],
  [
    "a hand where both players are all in",
    (r) => headsUp(r, [{ type: "raise", to: 10000 }, { type: "call" }]),
    /replayed hand is terminal/,
  ],
  [
    "a hand both blinds are all in for",
    (r) => headsUp(r, [], [50, 100]),
    /replayed hand is terminal/,
  ],
  [
    "a hand only the big blind can play",
    (r) => headsUp(r, [], [50, 10000]),
    /replayed hand is terminal/,
  ],
  [
    "a flop before the flop",
    (r) => (r.board = ["2c", "3d", "4h"]),
    /disagrees with replayed street/,
  ],
];

describe("bot engine requests", () => {
  it("rebuilds the hand a request describes", () => {
    const { id, state } = reconstructStateFromRequest(openingRequest());

    assert.equal(id, 1);
    assert.equal(state.phase.kind, "active");
  });

  it("lets the first player with chips post the small blind when the button has none", () => {
    const request = openingRequest();
    request.stacks = [0, 10000, 10000, 0, 0, 0];
    request.seat = 1;

    const { state } = reconstructStateFromRequest(request);

    assert.deepEqual(state.totalBets, [0, 50, 100, 0, 0, 0]);
    assert.deepEqual(state.phase, { kind: "active", actingSeat: 1 });
  });

  it("describes a hand the same way wherever the empty seats and the button are", () => {
    const seated = openingRequest();
    seated.stacks = [9000, 8000, 7000, 0, 0, 6000];
    seated.seat = 5;
    const moved = openingRequest();
    moved.button = 4;
    moved.stacks = [8000, 0, 7000, 6000, 9000, 0];

    const [{ state }, { state: again }] = [seated, moved].map(
      reconstructStateFromRequest,
    );

    assert.deepEqual(again, state);
    assert.deepEqual(state.initialStacks, seated.stacks);
  });

  it("offers a preflop four-bet to 2.4 times the three-bet", () => {
    const request = openingRequest();
    request.seat = 5;
    request.actions = [
      { type: "raise", to: 300 },
      { type: "raise", to: 900 },
    ];

    const { state } = reconstructStateFromRequest(request);
    const raises = computeLegalActions(state).filter(
      (action) => action.kind === "raise",
    );

    assert.equal(raises[0]?.raiseTo, 2160);
  });

  it("omits unopened preflop all-ins above 30 BB while keeping short, faced, and postflop jams", () => {
    const deepOpen = openingRequest();
    headsUp(deepOpen, [], [10000, 10000]);
    const deepIds = computeLegalActions(
      reconstructStateFromRequest(deepOpen).state,
    ).map((action) => action.actionId);
    assert.equal(deepIds.includes(7), false);

    const shortOpen = openingRequest();
    headsUp(shortOpen, [], [3000, 3000]);
    const shortIds = computeLegalActions(
      reconstructStateFromRequest(shortOpen).state,
    ).map((action) => action.actionId);
    assert.equal(shortIds.includes(7), true);

    const facingOpen = openingRequest();
    headsUp(facingOpen, [{ type: "raise", to: 250 }], [10000, 10000]);
    facingOpen.seat = 1;
    const facingIds = computeLegalActions(
      reconstructStateFromRequest(facingOpen).state,
    ).map((action) => action.actionId);
    assert.equal(facingIds.includes(7), true);

    const flopSpot = openingRequest();
    headsUp(flopSpot, calls(2), [10000, 10000]);
    flopSpot.seat = 1;
    flopSpot.board = ["2c", "7d", "Jc"];
    const flopIds = computeLegalActions(
      reconstructStateFromRequest(flopSpot).state,
    ).map((action) => action.actionId);
    assert.equal(flopIds.includes(7), true);
  });

  it("offers no actions once the hand is over", () => {
    const { state } = reconstructStateFromRequest(openingRequest());
    for (let i = 0; i < 5; i += 1) {
      applyConcreteActionInPlace(state, { kind: "fold" });
    }

    assert.deepEqual(computeLegalActions(state), []);
  });

  it("refuses a request that is not an object", () => {
    assert.throws(
      () => reconstructStateFromRequest([]),
      /request must be a JSON object/,
    );
  });

  for (const [what, change, error] of REFUSED) {
    it(`refuses ${what}`, () => {
      const request = openingRequest();
      change(request);

      assert.throws(() => reconstructStateFromRequest(request), error);
    });
  }
});
