// The UI catalog's recorded hands, checked like those in history-hands.js.

import { act, ohhHand } from "./history-hands.js";

/**
 * @param {string} winner
 * @param {number} amount
 * @param {string|null} [winningHand]
 * @param {string[]} [winningCards]
 */
function wonPot(winner, amount, winningHand = null, winningCards) {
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

/**
 * The turn and the river, checked by both players.
 * @param {number} firstActionNumber
 * @param {[string, string]} players - In the order they act
 * @param {[string, string]} cards - The turn and the river
 */
function checkedDown(firstActionNumber, [first, second], [turn, river]) {
  return [
    { id: 2, street: "Turn", cards: [turn], actions: [] },
    { id: 3, street: "River", cards: [river], actions: [] },
  ].map((round, index) => ({
    ...round,
    actions: [
      act(firstActionNumber + index * 2, first, "Check"),
      act(firstActionNumber + index * 2 + 1, second, "Check"),
    ],
  }));
}

/**
 * @param {number} firstActionNumber
 * @param {[string, string[]][]} shown - Who shows which cards, in order
 */
function showdown(firstActionNumber, shown) {
  return {
    id: 4,
    street: "Showdown",
    actions: shown.map(([playerId, cards], index) =>
      act(firstActionNumber + index, playerId, "Shows Cards", { cards }),
    ),
  };
}

/** Bob raises and Alice folds her big blind. */
export const catalogPreflopFoldHand = ohhHand({
  dealer_seat: 3,
  players: [
    { id: "player1", seat: 3, name: "Bob", starting_stack: 10 },
    { id: "player2", seat: 5, name: "Alice", starting_stack: 10 },
  ],
  rounds: [
    {
      id: 0,
      street: "Preflop",
      actions: [
        act(1, "player1", "Post SB", { amount: 0.25 }),
        act(2, "player2", "Post BB", { amount: 0.5 }),
        act(3, "player1", "Dealt Cards", { cards: ["Ah", "Kh"] }),
        act(4, "player2", "Dealt Cards", { cards: ["9c", "4d"] }),
        act(5, "player1", "Raise", { amount: 1.5 }),
        act(6, "player2", "Fold"),
      ],
    },
  ],
  pots: [wonPot("player1", 2)],
});

/** Bob turns a royal flush against Alice's set of aces, four-handed. */
export const catalogShowdownWinHand = ohhHand({
  dealer_seat: 5,
  players: [
    { id: "player1", seat: 1, name: "Bob", starting_stack: 10 },
    { id: "player2", seat: 2, name: "Alice", starting_stack: 8.5 },
    { id: "player3", seat: 4, name: "Charlie", starting_stack: 12 },
    { id: "player4", seat: 5, name: "Diana", starting_stack: 6.5 },
  ],
  rounds: [
    {
      id: 0,
      street: "Preflop",
      actions: [
        act(1, "player1", "Post SB", { amount: 0.25 }),
        act(2, "player2", "Post BB", { amount: 0.5 }),
        act(3, "player1", "Dealt Cards", { cards: ["Jh", "Th"] }),
        act(4, "player2", "Dealt Cards", { cards: ["As", "Ad"] }),
        act(5, "player3", "Dealt Cards", { cards: ["7c", "2d"] }),
        act(6, "player4", "Dealt Cards", { cards: ["Kd", "Qd"] }),
        act(7, "player3", "Raise", { amount: 1.5 }),
        act(8, "player4", "Call", { amount: 1.5 }),
        act(9, "player1", "Call", { amount: 1.5 }),
        act(10, "player2", "Call", { amount: 1.5 }),
      ],
    },
    {
      id: 1,
      street: "Flop",
      cards: ["Ah", "Kh", "Qh"],
      actions: [
        act(11, "player1", "Check"),
        act(12, "player2", "Bet", { amount: 2 }),
        act(13, "player3", "Fold"),
        act(14, "player4", "Fold"),
        act(15, "player1", "Call", { amount: 2 }),
      ],
    },
    ...checkedDown(16, ["player1", "player2"], ["5c", "2s"]),
    showdown(20, [
      ["player1", ["Jh", "Th"]],
      ["player2", ["As", "Ad"]],
    ]),
  ],
  pots: [wonPot("player1", 10, "Royal Flush", ["Ah", "Kh", "Qh", "Jh", "Th"])],
});

/** Bob's kings run into Alice's aces after a three-bet, five-handed. */
export const catalogShowdownLoseHand = ohhHand({
  dealer_seat: 5,
  players: [
    { id: "player1", seat: 0, name: "Bob", starting_stack: 10 },
    { id: "player2", seat: 1, name: "Alice", starting_stack: 12 },
    { id: "player3", seat: 3, name: "Charlie", starting_stack: 7.5 },
    { id: "player4", seat: 4, name: "Diana", starting_stack: 9 },
    { id: "player5", seat: 5, name: "Eve", starting_stack: 5 },
  ],
  rounds: [
    {
      id: 0,
      street: "Preflop",
      actions: [
        act(1, "player1", "Post SB", { amount: 0.25 }),
        act(2, "player2", "Post BB", { amount: 0.5 }),
        act(3, "player1", "Dealt Cards", { cards: ["Kc", "Ks"] }),
        act(4, "player2", "Dealt Cards", { cards: ["As", "Ad"] }),
        act(5, "player3", "Dealt Cards", { cards: ["9h", "9d"] }),
        act(6, "player4", "Dealt Cards", { cards: ["Jc", "Tc"] }),
        act(7, "player5", "Dealt Cards", { cards: ["5s", "5c"] }),
        act(8, "player3", "Call", { amount: 0.5 }),
        act(9, "player4", "Fold"),
        act(10, "player5", "Call", { amount: 0.5 }),
        act(11, "player1", "Raise", { amount: 1.5 }),
        act(12, "player2", "Raise", { amount: 3.5 }),
        act(13, "player3", "Fold"),
        act(14, "player5", "Fold"),
        act(15, "player1", "Call", { amount: 3.5 }),
      ],
    },
    {
      id: 1,
      street: "Flop",
      cards: ["Kd", "5h", "2c"],
      actions: [
        act(16, "player1", "Check"),
        act(17, "player2", "Bet", { amount: 2 }),
        act(18, "player1", "Call", { amount: 2 }),
      ],
    },
    ...checkedDown(19, ["player1", "player2"], ["Ac", "3s"]),
    showdown(23, [
      ["player1", ["Kc", "Ks"]],
      ["player2", ["As", "Ad"]],
    ]),
  ],
  pots: [wonPot("player2", 12, "Three As", ["As", "Ad", "Ac", "Kd", "5h"])],
});

/** Alice's trip queens beat Bob's two pair in a limped-and-raised pot. */
export const catalogSecondHand = ohhHand({
  game_number: "test123-2",
  start_date_utc: "2024-01-15T20:35:00Z",
  dealer_seat: 5,
  players: [
    { id: "player1", seat: 3, name: "Bob", starting_stack: 11.5 },
    { id: "player2", seat: 5, name: "Alice", starting_stack: 8.5 },
  ],
  rounds: [
    {
      id: 0,
      street: "Preflop",
      actions: [
        act(1, "player2", "Post SB", { amount: 0.25 }),
        act(2, "player1", "Post BB", { amount: 0.5 }),
        act(3, "player2", "Dealt Cards", { cards: ["Ah", "Qh"] }),
        act(4, "player1", "Dealt Cards", { cards: ["7s", "2d"] }),
        act(5, "player2", "Raise", { amount: 1 }),
        act(6, "player1", "Call", { amount: 1 }),
      ],
    },
    {
      id: 1,
      street: "Flop",
      cards: ["Qc", "7h", "3d"],
      actions: [act(7, "player1", "Check"), act(8, "player2", "Check")],
    },
    ...checkedDown(9, ["player1", "player2"], ["Qs", "5c"]),
    showdown(13, [
      ["player2", ["Ah", "Qh"]],
      ["player1", ["7s", "2d"]],
    ]),
  ],
  pots: [wonPot("player2", 2, "Three Qs", ["Qh", "Qc", "Qs", "Ah", "7h"])],
});

/** Every catalog hand, for the test that checks them. */
export const CATALOG_HISTORY_HANDS = {
  catalogPreflopFoldHand,
  catalogShowdownWinHand,
  catalogShowdownLoseHand,
  catalogSecondHand,
};
