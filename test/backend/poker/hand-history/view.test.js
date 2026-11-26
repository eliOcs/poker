import { describe, it, beforeEach } from "node:test";
import assert from "assert";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";
import * as Game from "../../../../src/backend/poker/game.js";

/** Creates a base OHH hand structure for testing */
function createTestHand(overrides = {}) {
  return {
    spec_version: "1.4.6",
    site_name: "Pluton Poker",
    game_number: "test-1",
    start_date_utc: "2024-01-01T00:00:00Z",
    game_type: "Holdem",
    bet_limit: { bet_type: "NL" },
    table_size: 6,
    dealer_seat: 0,
    small_blind_amount: 25,
    big_blind_amount: 50,
    ante_amount: 0,
    players: [
      { id: "player1", seat: 0, name: "Alice", starting_stack: 1000 },
      { id: "player2", seat: 1, name: "Bob", starting_stack: 1000 },
    ],
    rounds: [{ id: 0, street: "Preflop", actions: [] }],
    pots: [],
    ...overrides,
  };
}

describe("hand-history-view", function () {
  let testGame;

  beforeEach(function () {
    // Create a fresh game for each test
    testGame = Game.create({ seats: 6 });
    // Clear cache and recorders before each test
    HandHistory.clearCache();
    HandHistory.clearRecorder(testGame.id);
  });

  describe("filterHandForPlayer", function () {
    it("shows own cards", function () {
      const hand = createTestHand({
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
      });

      const filtered = HandHistory.filterHandForPlayer(hand, "player1");

      assert.deepStrictEqual(filtered.rounds[0].actions[0].cards, ["Ah", "Kh"]);
      assert.deepStrictEqual(filtered.rounds[0].actions[1].cards, ["??", "??"]);
    });

    it("converts action amounts from dollars to cents", function () {
      const hand = createTestHand({
        rounds: [
          {
            id: 0,
            street: "Preflop",
            actions: [
              {
                action_number: 1,
                player_id: "player1",
                action: "Post SB",
                amount: 25,
              },
              {
                action_number: 2,
                player_id: "player2",
                action: "Post BB",
                amount: 50,
              },
              {
                action_number: 3,
                player_id: "player1",
                action: "Raise",
                amount: 150,
              },
            ],
          },
        ],
        pots: [
          {
            number: 0,
            amount: 400,
            player_wins: [
              { player_id: "player1", win_amount: 400, contributed_rake: 0 },
            ],
          },
        ],
      });

      const filtered = HandHistory.filterHandForPlayer(hand, "player1");

      assert.strictEqual(filtered.rounds[0].actions[0].amount, 2500);
      assert.strictEqual(filtered.rounds[0].actions[1].amount, 5000);
      assert.strictEqual(filtered.rounds[0].actions[2].amount, 15000);
      assert.strictEqual(filtered.pots[0].amount, 40000);
      assert.strictEqual(filtered.pots[0].player_wins[0].win_amount, 40000);
    });

    it("shows opponent cards if they showed at showdown", function () {
      const hand = createTestHand({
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
          {
            id: 1,
            street: "Showdown",
            actions: [
              {
                action_number: 3,
                player_id: "player2",
                action: "Shows Cards",
                cards: ["Qc", "Jc"],
              },
            ],
          },
        ],
      });

      const filtered = HandHistory.filterHandForPlayer(hand, "player1");
      assert.deepStrictEqual(filtered.rounds[0].actions[1].cards, ["Qc", "Jc"]);
    });

    it("shows only the specific opponent card that was revealed", function () {
      const hand = createTestHand({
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
          {
            id: 1,
            street: "Showdown",
            actions: [
              {
                action_number: 3,
                player_id: "player2",
                action: "Shows Cards",
                cards: ["Qc"],
              },
            ],
          },
        ],
      });

      const filtered = HandHistory.filterHandForPlayer(hand, "player1");
      assert.deepStrictEqual(filtered.rounds[0].actions[1].cards, ["Qc", "??"]);
    });
  });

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
      assert.strictEqual(summary.winner_name, "Alice");
      assert.strictEqual(summary.winner_id, "player1");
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
      assert.strictEqual(summary.winner_name, "Bob");
    });
  });

  describe("getHandView", function () {
    it("places each player at their seat index", function () {
      const hand = createTestHand({
        players: [
          { id: "player1", seat: 0, name: "Alice", starting_stack: 1000 },
          { id: "player2", seat: 2, name: "Bob", starting_stack: 500 },
        ],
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
      });

      // getHandView expects data converted by filterHandForPlayer first
      const filtered = HandHistory.filterHandForPlayer(hand, "player1");
      const view = HandHistory.getHandView(filtered, "player1");

      assert.strictEqual(view.seats[0].empty, false);
      assert.strictEqual(view.seats[0].player.name, "Alice");
      assert.strictEqual(view.seats[0].stack, 100000);
      assert.strictEqual(view.seats[1].empty, true);
      assert.strictEqual(view.seats[2].empty, false);
      assert.strictEqual(view.seats[2].player.name, "Bob");
      assert.strictEqual(view.seats[2].stack, 50000);
    });

    it("marks the dealer's seat as the button", function () {
      const hand = createTestHand({
        dealer_seat: 2,
        players: [
          { id: "player1", seat: 0, name: "Alice", starting_stack: 1000 },
          { id: "player2", seat: 1, name: "Bob", starting_stack: 1000 },
          { id: "player3", seat: 2, name: "Carol", starting_stack: 1000 },
        ],
      });

      const filtered = HandHistory.filterHandForPlayer(hand, "player1");
      const view = HandHistory.getHandView(filtered, "player1");

      assert.strictEqual(view.seats[view.button].player.name, "Carol");
    });

    it("handles null player names gracefully", function () {
      const hand = createTestHand({
        players: [
          { id: "player1", seat: 0, name: null, starting_stack: 1000 },
          { id: "player2", seat: 1, name: null, starting_stack: 500 },
        ],
      });

      // getHandView expects data converted by filterHandForPlayer first
      const filtered = HandHistory.filterHandForPlayer(hand, "player1");
      const view = HandHistory.getHandView(filtered, "player1");

      // Null name for current player should show "Seat N", not "null"
      assert.strictEqual(view.seats[0].player.name, "Seat 1");
      assert.ok(!view.seats[0].player.name.includes("null"));

      // Null name for other player should show "Seat N", not "null"
      assert.strictEqual(view.seats[1].player.name, "Seat 2");
      assert.ok(!view.seats[1].player.name.includes("null"));
    });

    it("includes winner information in seat data", function () {
      const hand = {
        spec_version: "1.4.6",
        site_name: "Pluton Poker",
        game_number: "test-1",
        start_date_utc: "2024-01-01T00:00:00Z",
        game_type: "Holdem",
        bet_limit: { bet_type: "NL" },
        table_size: 6,
        dealer_seat: 0,
        small_blind_amount: 25,
        big_blind_amount: 50,
        ante_amount: 0,
        players: [
          { id: "player1", seat: 0, name: "Alice", starting_stack: 1000 },
          { id: "player2", seat: 1, name: "Bob", starting_stack: 500 },
        ],
        rounds: [
          {
            id: 0,
            street: "Preflop",
            actions: [],
          },
        ],
        pots: [
          {
            number: 0,
            amount: 200,
            winning_hand: "Two Pair, Aces and Kings",
            winning_cards: ["Ah", "Ad", "Kh", "Kd", "Qc"],
            player_wins: [
              { player_id: "player1", win_amount: 200, contributed_rake: 0 },
            ],
          },
        ],
      };

      // getHandView expects data converted by filterHandForPlayer first
      const filtered = HandHistory.filterHandForPlayer(hand, "player1");
      const view = HandHistory.getHandView(filtered, "player1");

      // Winner should have handResult and handRank
      assert.strictEqual(view.seats[0].handResult, 20000);
      assert.strictEqual(view.seats[0].handRank, "Two Pair, Aces and Kings");
      assert.deepStrictEqual(view.seats[0].winningCards, [
        "Ah",
        "Ad",
        "Kh",
        "Kd",
        "Qc",
      ]);

      // Non-winner should not have handResult
      assert.strictEqual(view.seats[1].handResult, undefined);
      assert.strictEqual(view.seats[1].handRank, undefined);
    });

    it("returns isSplit=true and no playerName for split pots", function () {
      // Regression test: split pots used to show only the first winner's name
      // (e.g. "Angel wins!") instead of indicating a split.
      const hand = createTestHand({
        players: [
          { id: "player1", seat: 0, name: "Alice", starting_stack: 1000 },
          { id: "player2", seat: 1, name: "Bob", starting_stack: 500 },
          { id: "player3", seat: 2, name: "Carol", starting_stack: 500 },
        ],
        rounds: [{ id: 0, street: "Preflop", actions: [] }],
        pots: [
          {
            number: 0,
            amount: 300,
            winning_hand: "Straight, Q high",
            winning_cards: ["9s", "Ts", "Qc", "Jh", "8c"],
            player_wins: [
              { player_id: "player1", win_amount: 100, contributed_rake: 0 },
              { player_id: "player2", win_amount: 100, contributed_rake: 0 },
              { player_id: "player3", win_amount: 100, contributed_rake: 0 },
            ],
          },
        ],
      });

      const filtered = HandHistory.filterHandForPlayer(hand, "player1");
      const view = HandHistory.getHandView(filtered, "player1");

      assert.strictEqual(view.winnerMessage.isSplit, true);
      assert.strictEqual(view.winnerMessage.playerName, undefined);
      assert.strictEqual(view.winnerMessage.handRank, "Straight, Q high");
      assert.strictEqual(view.winnerMessage.amount, 30000); // 300 cents total pot

      // All three split-pot winners must be flagged isWinner=true so the seat
      // highlights them regardless of their individual net result.
      assert.strictEqual(
        view.seats[0].isWinner,
        true,
        "player1 should be winner",
      );
      assert.strictEqual(
        view.seats[1].isWinner,
        true,
        "player2 should be winner",
      );
      assert.strictEqual(
        view.seats[2].isWinner,
        true,
        "player3 should be winner",
      );
    });

    it("returns isSplit=false with playerName for single winner", function () {
      const hand = createTestHand({
        players: [
          { id: "player1", seat: 0, name: "Alice", starting_stack: 1000 },
          { id: "player2", seat: 1, name: "Bob", starting_stack: 500 },
        ],
        rounds: [{ id: 0, street: "Preflop", actions: [] }],
        pots: [
          {
            number: 0,
            amount: 200,
            winning_hand: "Pair, Aces",
            winning_cards: ["Ah", "Ad", "Kh", "Qc", "Jd"],
            player_wins: [
              { player_id: "player1", win_amount: 200, contributed_rake: 0 },
            ],
          },
        ],
      });

      const filtered = HandHistory.filterHandForPlayer(hand, "player1");
      const view = HandHistory.getHandView(filtered, "player1");

      assert.strictEqual(view.winnerMessage.isSplit, false);
      assert.strictEqual(view.winnerMessage.playerName, "Alice");
      assert.strictEqual(view.winnerMessage.amount, 20000); // 200 cents
    });

    it("calculates netResult and endingStack from contributions and winnings", function () {
      const hand = createTestHand({
        rounds: [
          {
            id: 0,
            street: "Preflop",
            actions: [
              {
                action_number: 1,
                player_id: "player1",
                action: "Post SB",
                amount: 25,
              },
              {
                action_number: 2,
                player_id: "player2",
                action: "Post BB",
                amount: 50,
              },
              {
                action_number: 3,
                player_id: "player1",
                action: "Raise",
                amount: 150,
              },
              {
                action_number: 4,
                player_id: "player2",
                action: "Call",
                amount: 150,
              },
            ],
          },
        ],
        pots: [
          {
            number: 0,
            amount: 300,
            player_wins: [
              { player_id: "player1", win_amount: 300, contributed_rake: 0 },
            ],
          },
        ],
      });

      // getHandView expects data converted by filterHandForPlayer first
      const filtered = HandHistory.filterHandForPlayer(hand, "player1");
      const view = HandHistory.getHandView(filtered, "player1");

      // Player 1: contributed $150, won $300 → net +$150 (15000 cents)
      assert.strictEqual(view.seats[0].netResult, 15000);
      assert.strictEqual(view.seats[0].endingStack, 115000);

      // Player 2: contributed $150, won $0 → net -$150 (-15000 cents)
      assert.strictEqual(view.seats[1].netResult, -15000);
      assert.strictEqual(view.seats[1].endingStack, 85000);
    });
  });
});
