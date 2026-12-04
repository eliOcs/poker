/** Creates a base OHH hand structure for testing */
export function createTestHand(overrides = {}) {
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
