/**
 * Recorded hands as the server reads them from its files: Open Hand History
 * with amounts in dollars and seats counted from 0. Plain data, so a backend
 * test can check that each is a hand the game could have played.
 */

/**
 * @param {number} actionNumber
 * @param {string} playerId
 * @param {string} action
 * @param {object} [details]
 */
export function act(actionNumber, playerId, action, details = {}) {
  return {
    action_number: actionNumber,
    player_id: playerId,
    action,
    ...details,
  };
}

/** @param {object} overrides */
export function ohhHand(overrides) {
  return {
    spec_version: "1.4.6",
    site_name: "Pluton Poker",
    game_number: "test123-1",
    start_date_utc: "2024-01-15T20:30:00Z",
    game_type: "Holdem",
    bet_limit: { bet_type: "NL" },
    table_size: 6,
    dealer_seat: 0,
    small_blind_amount: 0.25,
    big_blind_amount: 0.5,
    ante_amount: 0,
    ...overrides,
  };
}

const headsUpPreflop = {
  id: 0,
  street: "Preflop",
  actions: [
    act(1, "player1", "Post SB", { amount: 25 }),
    act(2, "player2", "Post BB", { amount: 50 }),
    act(3, "player1", "Dealt Cards", { cards: ["Ah", "Kh"] }),
    act(4, "player2", "Dealt Cards", { cards: ["Qc", "Jc"] }),
    act(5, "player1", "Raise", { amount: 150 }),
    act(6, "player2", "Call", { amount: 150 }),
  ],
};

const headsUp = {
  dealer_seat: 3,
  small_blind_amount: 25,
  big_blind_amount: 50,
  players: [
    { id: "player1", seat: 3, name: "Alice", starting_stack: 1000 },
    { id: "player2", seat: 5, name: "Bob", starting_stack: 1000 },
  ],
};

/** Alice bets the flop and Bob folds. */
export const foldedOnFlopHand = ohhHand({
  ...headsUp,
  rounds: [
    headsUpPreflop,
    {
      id: 1,
      street: "Flop",
      cards: ["Qh", "Jd", "2s"],
      actions: [
        act(7, "player2", "Check"),
        act(8, "player1", "Bet", { amount: 100 }),
        act(9, "player2", "Fold"),
      ],
    },
  ],
  pots: [
    {
      number: 0,
      amount: 400,
      winning_hand: null,
      player_wins: [
        { player_id: "player1", win_amount: 400, contributed_rake: 0 },
      ],
    },
  ],
});

/** Bob folds to Alice's raise before the flop. */
export const foldedPreflopHand = ohhHand({
  ...headsUp,
  game_number: "test123-3",
  rounds: [
    {
      ...headsUpPreflop,
      actions: [
        ...headsUpPreflop.actions.slice(0, -1),
        act(6, "player2", "Fold"),
      ],
    },
  ],
  pots: [
    {
      number: 0,
      amount: 200,
      winning_hand: null,
      player_wins: [
        { player_id: "player1", win_amount: 200, contributed_rake: 0 },
      ],
    },
  ],
});

/** Bob's two pair beats Alice's ace high at showdown. */
export const showdownHand = ohhHand({
  ...headsUp,
  game_number: "test123-2",
  rounds: [
    headsUpPreflop,
    {
      id: 1,
      street: "Flop",
      cards: ["Qh", "Jd", "2s"],
      actions: [
        act(7, "player2", "Check"),
        act(8, "player1", "Bet", { amount: 100 }),
        act(9, "player2", "Call", { amount: 100 }),
      ],
    },
    {
      id: 2,
      street: "Turn",
      cards: ["5c"],
      actions: [act(10, "player2", "Check"), act(11, "player1", "Check")],
    },
    {
      id: 3,
      street: "River",
      cards: ["8h"],
      actions: [
        act(12, "player2", "Bet", { amount: 100 }),
        act(13, "player1", "Call", { amount: 100 }),
      ],
    },
    {
      id: 4,
      street: "Showdown",
      actions: [
        act(14, "player1", "Shows Cards", { cards: ["Ah", "Kh"] }),
        act(15, "player2", "Shows Cards", { cards: ["Qc", "Jc"] }),
      ],
    },
  ],
  pots: [
    {
      number: 0,
      amount: 700,
      winning_hand: "Two Pair, Qs and Js",
      winning_cards: ["Qc", "Jc", "Qh", "Jd", "8h"],
      player_wins: [
        { player_id: "player2", win_amount: 700, contributed_rake: 0 },
      ],
    },
  ],
});

const allInBoard = [
  { id: 1, street: "Flop", cards: ["Qd", "Jc", "8h"] },
  { id: 2, street: "Turn", cards: ["4s"], actions: [] },
  { id: 3, street: "River", cards: ["2d"], actions: [] },
];

/**
 * Carol is all-in before the flop for less than Alice and Bob, and Bob bets
 * more on the flop than Alice has: Carol's set takes the main pot, Alice's
 * aces the side pot, and Bob gets back what Alice could not call.
 */
export const sidePotHand = ohhHand({
  game_number: "test123-4",
  players: [
    { id: "player3", seat: 0, name: "Carol", starting_stack: 10 },
    { id: "player1", seat: 1, name: "Alice", starting_stack: 40 },
    { id: "player2", seat: 2, name: "Bob", starting_stack: 100 },
  ],
  rounds: [
    {
      id: 0,
      street: "Preflop",
      actions: [
        act(1, "player1", "Post SB", { amount: 0.25 }),
        act(2, "player2", "Post BB", { amount: 0.5 }),
        act(3, "player3", "Dealt Cards", { cards: ["Qs", "Qh"] }),
        act(4, "player1", "Dealt Cards", { cards: ["Ah", "Ad"] }),
        act(5, "player2", "Dealt Cards", { cards: ["Kc", "Kd"] }),
        act(6, "player3", "Raise", { amount: 10, is_allin: true }),
        act(7, "player1", "Call", { amount: 10 }),
        act(8, "player2", "Call", { amount: 10 }),
      ],
    },
    {
      ...allInBoard[0],
      actions: [
        act(9, "player1", "Check"),
        act(10, "player2", "Bet", { amount: 90, is_allin: true }),
        act(11, "player1", "Call", { amount: 30, is_allin: true }),
      ],
    },
    allInBoard[1],
    allInBoard[2],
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
    {
      number: 0,
      amount: 30,
      winning_hand: "Three Qs",
      winning_cards: ["Qs", "Qh", "Qd", "Jc", "8h"],
      player_wins: [
        { player_id: "player3", win_amount: 30, contributed_rake: 0 },
      ],
    },
    {
      number: 1,
      amount: 60,
      winning_hand: "Pair of As",
      winning_cards: ["Ah", "Ad", "Qd", "Jc", "8h"],
      player_wins: [
        { player_id: "player1", win_amount: 60, contributed_rake: 0 },
      ],
    },
    {
      number: 2,
      amount: 60,
      winning_hand: null,
      player_wins: [
        { player_id: "player2", win_amount: 60, contributed_rake: 0 },
      ],
    },
  ],
});

/**
 * Bob shoves the flop for more than Alice has: Alice's aces win the only
 * pot, and Bob gets back what she could not call.
 */
export const coveredAllInHand = ohhHand({
  ...headsUp,
  game_number: "test123-5",
  players: [
    { id: "player1", seat: 3, name: "Alice", starting_stack: 300 },
    { id: "player2", seat: 5, name: "Bob", starting_stack: 1000 },
  ],
  rounds: [
    {
      id: 0,
      street: "Preflop",
      actions: [
        act(1, "player1", "Post SB", { amount: 25 }),
        act(2, "player2", "Post BB", { amount: 50 }),
        act(3, "player1", "Dealt Cards", { cards: ["Ah", "Ad"] }),
        act(4, "player2", "Dealt Cards", { cards: ["Kc", "Kd"] }),
        act(5, "player1", "Call", { amount: 50 }),
        act(6, "player2", "Check"),
      ],
    },
    {
      ...allInBoard[0],
      actions: [
        act(7, "player2", "Bet", { amount: 950, is_allin: true }),
        act(8, "player1", "Call", { amount: 250, is_allin: true }),
      ],
    },
    allInBoard[1],
    allInBoard[2],
    {
      id: 4,
      street: "Showdown",
      actions: [
        act(9, "player2", "Shows Cards", { cards: ["Kc", "Kd"] }),
        act(10, "player1", "Shows Cards", { cards: ["Ah", "Ad"] }),
      ],
    },
  ],
  pots: [
    {
      number: 0,
      amount: 600,
      winning_hand: "Pair of As",
      winning_cards: ["Ah", "Ad", "Qd", "Jc", "8h"],
      player_wins: [
        { player_id: "player1", win_amount: 600, contributed_rake: 0 },
      ],
    },
    {
      number: 1,
      amount: 700,
      winning_hand: null,
      player_wins: [
        { player_id: "player2", win_amount: 700, contributed_rake: 0 },
      ],
    },
  ],
});

/** Every recorded hand here, for the test that checks them. */
export const HISTORY_HANDS = {
  foldedOnFlopHand,
  foldedPreflopHand,
  showdownHand,
  sidePotHand,
  coveredAllInHand,
};
