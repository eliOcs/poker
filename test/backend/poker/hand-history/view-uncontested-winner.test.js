import { describe, it } from "node:test";
import assert from "node:assert";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";

describe("hand-history view of an uncontested winner", function () {
  it("names the hand the winner showed", function () {
    const view = foldedOpponentViewOfFlopWin({ winnerShows: true });

    assert.strictEqual(view.winnerMessage?.handRank, "Three Qs");
    assert.strictEqual(seatHandRank(view, 0), "Three Qs");
  });

  it("names no hand when the winner mucked", function () {
    const view = foldedOpponentViewOfFlopWin({ winnerShows: false });

    assert.strictEqual(view.winnerMessage?.handRank, undefined);
    assert.strictEqual(seatHandRank(view, 0), undefined);
  });
});

/**
 * @param {import('../../../../src/backend/poker/hand-history/view.js').HistoryView} view
 * @param {number} index
 */
function seatHandRank(view, index) {
  const seat = view.seats[index];
  assert.ok(seat && !seat.empty);
  return seat.handRank;
}

/** @param {{ winnerShows: boolean }} options */
function foldedOpponentViewOfFlopWin({ winnerShows }) {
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
      { id: "player2", seat: 1, name: "Bob", starting_stack: 1000 },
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
            cards: ["Qh", "Qd"],
          },
          {
            action_number: 2,
            player_id: "player2",
            action: "Dealt Cards",
            cards: ["9c", "8c"],
          },
        ],
      },
      {
        id: 1,
        street: "Flop",
        cards: ["Qs", "7d", "2c"],
        actions: [
          { action_number: 3, player_id: "player1", action: "Bet", amount: 2 },
          { action_number: 4, player_id: "player2", action: "Fold" },
          ...(winnerShows
            ? [
                {
                  action_number: 5,
                  player_id: "player1",
                  action: "Shows Cards",
                  cards: ["Qh", "Qd"],
                },
              ]
            : []),
        ],
      },
    ],
    pots: [
      {
        number: 0,
        amount: 2,
        winning_hand: null,
        player_wins: [
          { player_id: "player1", win_amount: 2, contributed_rake: 0 },
        ],
      },
    ],
  };
  const filtered = HandHistory.filterHandForPlayer(hand, "player2");
  return HandHistory.getHandView(filtered, "player2");
}
