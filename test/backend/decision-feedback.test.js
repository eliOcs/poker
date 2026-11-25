import { describe, it } from "node:test";
import assert from "node:assert";
import { gradeDecision } from "../../src/backend/decision-feedback.js";

/** Facing an open to 250: fold, call, or 3-bet to 750 or 1200. */
/** @type {import('../../src/backend/decision-feedback.js').DecisionSpot} */
const FACING_OPEN = "facingBet";
const STRATEGY = [
  { type: "fold", p: 0.03 },
  { type: "call", p: 0.17 },
  { type: "raise", to: 750, p: 0.8 },
  { type: "raise", to: 1200, p: 0 },
];

/** @param {import('../../src/backend/bot-engine.js').EngineAction} action */
const grade = (action) => gradeDecision(STRATEGY, action, FACING_OPEN).grade;

describe("decision feedback", () => {
  it("grades an action by how often the strategy takes it", () => {
    assert.deepStrictEqual(
      [
        grade({ type: "raise", to: 750 }),
        grade({ type: "call" }),
        grade({ type: "fold" }),
      ],
      ["optimal", "close", "suboptimal"],
    );
  });

  it("counts a near size as the engine's, and an unused size as only close", () => {
    assert.deepStrictEqual(
      [grade({ type: "raise", to: 800 }), grade({ type: "raise", to: 1200 })],
      ["optimal", "close"],
    );
  });

  it("lists the strategy it plays, with the learner's choice marked", () => {
    assert.deepStrictEqual(
      gradeDecision(STRATEGY, { type: "raise", to: 1200 }, FACING_OPEN),
      {
        grade: "close",
        strategy: [
          { action: "fold", frequency: 0.03 },
          { action: "call", frequency: 0.17 },
          { action: "raise", to: 750, frequency: 0.8 },
          { action: "raise", to: 1200, frequency: 0 },
        ],
        chosen: 3,
      },
    );
  });

  it("adds a size the engine does not consider at all", () => {
    const feedback = gradeDecision(
      [
        { type: "call", p: 0.5 },
        { type: "raise", to: 300, p: 0.5 },
      ],
      { type: "raise", to: 2000 },
      "unopened",
    );

    assert.deepStrictEqual(feedback, {
      grade: "close",
      strategy: [
        { action: "check", frequency: 0.5 },
        { action: "bet", to: 300, frequency: 0.5 },
        { action: "bet", to: 2000, frequency: 0 },
      ],
      chosen: 2,
    });
  });
});
