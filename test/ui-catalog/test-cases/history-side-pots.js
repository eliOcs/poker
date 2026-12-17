/**
 * UI Catalog Test Cases - A hand history with a side pot and an uncalled bet
 */

import { createMockView } from "/fixtures.js";
import {
  createOHHHand,
  createHandListItem,
  historyView,
} from "../test-cases-history.js";

/**
 * @param {number} actionNumber
 * @param {string} playerId
 * @param {string} action
 * @param {object} [details]
 */
function act(actionNumber, playerId, action, details = {}) {
  return {
    action_number: actionNumber,
    player_id: playerId,
    action,
    ...details,
  };
}

/**
 * @param {number} amount
 * @param {string|null} winningHand
 * @param {string[]|undefined} winningCards
 * @param {string} winner
 */
function pot(amount, winningHand, winningCards, winner) {
  return {
    number: 0,
    amount,
    winning_hand: winningHand,
    ...(winningCards ? { winning_cards: winningCards } : {}),
    player_wins: [
      { player_id: winner, win_amount: amount, contributed_rake: 0 },
    ],
  };
}

export const HISTORY_SIDE_POT_TEST_CASES = {
  "history-side-pots": () => {
    const hand = createOHHHand({
      game_number: "test123-4",
      players: [
        { id: "player3", seat: 0, name: "Carol", starting_stack: 1000 },
        { id: "player1", seat: 1, name: "Alice", starting_stack: 4000 },
        { id: "player2", seat: 2, name: "Bob", starting_stack: 10000 },
      ],
      rounds: [
        {
          id: 0,
          street: "Preflop",
          actions: [
            act(1, "player1", "Post SB", { amount: 25 }),
            act(2, "player2", "Post BB", { amount: 50 }),
            act(3, "player3", "Dealt Cards", { cards: ["Qs", "Qh"] }),
            act(4, "player1", "Dealt Cards", { cards: ["Ah", "Ad"] }),
            act(5, "player2", "Dealt Cards", { cards: ["Kc", "Kd"] }),
            act(6, "player3", "Raise", { amount: 1000, is_allin: true }),
            act(7, "player1", "Call", { amount: 1000 }),
            act(8, "player2", "Call", { amount: 1000 }),
          ],
        },
        {
          id: 1,
          street: "Flop",
          cards: ["Qd", "Jc", "8h"],
          actions: [
            act(9, "player1", "Check"),
            act(10, "player2", "Bet", { amount: 9000, is_allin: true }),
            act(11, "player1", "Call", { amount: 3000, is_allin: true }),
          ],
        },
        { id: 2, street: "Turn", cards: ["4s"], actions: [] },
        { id: 3, street: "River", cards: ["2d"], actions: [] },
        {
          id: 4,
          street: "Showdown",
          actions: [
            act(12, "player3", "Shows Cards", { cards: ["Qs", "Qh"] }),
            act(13, "player1", "Shows Cards", { cards: ["Ah", "Ad"] }),
            act(14, "player2", "Shows Cards", { cards: ["Kc", "Kd"] }),
          ],
        },
      ],
      pots: [
        pot(
          3000,
          "Three of a Kind, Queens",
          ["Qs", "Qh", "Qd", "Jc", "8h"],
          "player3",
        ),
        pot(6000, "Pair of Aces", ["Ah", "Ad", "Qd", "Jc", "8h"], "player1"),
        pot(6000, null, undefined, "player2"),
      ],
    });

    return historyView({
      handNumber: 4,
      playerId: "player1",
      handList: [
        createHandListItem({
          game_number: "test123-4",
          hand_number: 4,
          hole_cards: ["Ah", "Ad"],
          pot: 15000,
          is_winner: true,
          net_result: 2000,
        }),
      ],
      hand,
      view: createMockView(hand, "player1"),
    });
  },
};

export const HISTORY_SIDE_POT_IDS = Object.keys(HISTORY_SIDE_POT_TEST_CASES);
