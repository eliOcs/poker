import { describe, it } from "node:test";
import assert from "assert";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";
import { createTestHand } from "./test-hand.js";

describe("getHandSummary", function () {
  it("returns correct summary", function () {
    const hand = createTestHand({
      game_number: "abc123-5",
      rounds: [
        {
          id: 0,
          street: "Preflop",
          actions: [
            {
              action_number: 1,
              player_id: "player1",
              action: "Dealt Cards",
              cards: ["Ah", "Kh"],
            },
            {
              action_number: 2,
              player_id: "player2",
              action: "Dealt Cards",
              cards: ["Qc", "Jc"],
            },
          ],
        },
      ],
      pots: [
        {
          number: 0,
          amount: 200,
          player_wins: [
            { player_id: "player1", win_amount: 200, contributed_rake: 0 },
          ],
        },
      ],
    });

    const summary = HandHistory.getHandSummary(hand, "player1");

    assert.strictEqual(summary.game_number, "abc123-5");
    assert.strictEqual(summary.hand_number, 5);
    assert.deepStrictEqual(summary.hole_cards, ["Ah", "Kh"]);
    assert.strictEqual(summary.pot, 20000); // 200 dollars → 20000 cents
    assert.strictEqual(summary.is_winner, true);
  });

  it("marks is_winner false for non-winners", function () {
    const hand = createTestHand({
      game_number: "abc123-5",
      rounds: [
        {
          id: 0,
          street: "Preflop",
          actions: [
            {
              action_number: 1,
              player_id: "player1",
              action: "Dealt Cards",
              cards: ["Ah", "Kh"],
            },
          ],
        },
      ],
      pots: [
        {
          number: 0,
          amount: 200,
          player_wins: [
            { player_id: "player2", win_amount: 200, contributed_rake: 0 },
          ],
        },
      ],
    });

    const summary = HandHistory.getHandSummary(hand, "player1");
    assert.strictEqual(summary.is_winner, false);
  });

  it("shows only the card a winner chose to show", function () {
    const hand = createTestHand({
      rounds: [
        {
          id: 0,
          street: "Preflop",
          actions: [
            {
              action_number: 1,
              player_id: "player2",
              action: "Dealt Cards",
              cards: ["Qc", "Jc"],
            },
            {
              action_number: 2,
              player_id: "player2",
              action: "Shows Cards",
              cards: ["Jc"],
            },
          ],
        },
      ],
      pots: [
        {
          number: 0,
          amount: 200,
          player_wins: [
            { player_id: "player2", win_amount: 200, contributed_rake: 0 },
          ],
        },
      ],
    });

    const summary = HandHistory.getHandSummary(hand, "player1");
    assert.deepStrictEqual(summary.winner_hole_cards, ["??", "Jc"]);
  });
});
