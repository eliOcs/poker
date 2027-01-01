import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decideRequest } from "../../../src/backend/deepcfr/model.js";
import { RANGE_NET } from "../../../src/backend/deepcfr/preflop-range-net.js";

const ALL_IN = { type: "raise", to: 1000 };
const FOLD = { type: "fold" };

/** @type {[string, "search" | "blueprint", object][]} */
const LAST_TO_CALL = [
  [
    "heads-up",
    "search",
    { stacks: [1000, 9000, 0, 0, 0, 0], seat: 1, actions: [ALL_IN] },
  ],
  [
    "from the blinds at a bigger table",
    "blueprint",
    {
      stacks: [9000, 9000, 9000, 1000, 9000, 9000],
      seat: 2,
      actions: [ALL_IN, FOLD, FOLD, FOLD, FOLD],
    },
  ],
];

describe("bot engine facing an all-in", () => {
  for (const [where, source, hand] of LAST_TO_CALL) {
    it(`only calls or folds when nobody could answer a raise, ${where}`, () => {
      const decision = decideRequest(RANGE_NET, {
        ...{ id: 1, button: 0, board: [], hole: ["As", "Ks"] },
        ...hand,
      });

      assert.deepEqual(decision, {
        ...{ id: 1, source },
        strategy: [{ type: "call", p: 1 }],
      });
    });
  }

  it("may still raise while another player can call", () => {
    const { strategy } = decideRequest(RANGE_NET, {
      ...{ id: 1, button: 0, board: [], hole: ["As", "Ks"], seat: 4 },
      stacks: [9000, 9000, 9000, 1000, 9000, 9000],
      actions: [ALL_IN],
    });

    assert.ok(strategy.some(({ type }) => type === "raise"));
  });
});
