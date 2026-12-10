import * as Store from "../../src/backend/store.js";
import { writeHandToFile } from "../../src/backend/poker/hand-history/io.js";

/**
 * @param {string[]} playerIds
 * @param {{ small: number, big: number }} blinds
 */
function blindsThenFolds([small, big, ...others], blinds) {
  return [
    {
      action_number: 1,
      player_id: small,
      action: "Post SB",
      amount: blinds.small,
    },
    { action_number: 2, player_id: big, action: "Post BB", amount: blinds.big },
    ...[...others, small].map((playerId, index) => ({
      action_number: index + 3,
      player_id: playerId,
      action: "Fold",
    })),
  ];
}

/**
 * The hand history and table links a tournament table leaves once it has
 * recorded a hand.
 * @param {string} tournamentId
 * @param {string} tableId
 * @param {string[]} playerIds
 * @param {Record<string, unknown>} [change]
 * @param {{ small: number, big: number }} [blinds] - in dollars
 */
export function writeTournamentTable(
  tournamentId,
  tableId,
  playerIds,
  change = {},
  blinds = { small: 25, big: 50 },
) {
  const hand = {
    spec_version: "1.4.7",
    site_name: "Pluton Poker",
    game_number: `${tableId}-7`,
    start_date_utc: "2026-04-01T12:30:00.000Z",
    game_type: "Holdem",
    bet_limit: { bet_type: "NL" },
    table_name: "Final Table",
    table_size: 6,
    dealer_seat: 1,
    small_blind_amount: blinds.small,
    big_blind_amount: blinds.big,
    ante_amount: 0,
    players: playerIds.map((id, index) => ({
      id,
      seat: index + 1,
      name: id,
      starting_stack: 5000,
    })),
    rounds: [
      { id: 1, street: "Preflop", actions: blindsThenFolds(playerIds, blinds) },
    ],
    pots: [
      {
        number: 0,
        amount: blinds.small + blinds.big,
        player_wins: [
          {
            player_id: playerIds[1],
            win_amount: blinds.small + blinds.big,
            contributed_rake: 0,
          },
        ],
      },
    ],
    tournament: true,
    tournament_info: {
      tournament_number: tournamentId,
      name: "Recovered MTT",
      start_date_utc: "2026-04-01T12:00:00.000Z",
      currency: "USD",
      buyin_amount: 5,
      fee_amount: 0,
      initial_stack: 5000,
      type: "MTT",
      flags: [],
      speed: { type: "Semi-Turbo", round_time: 900 },
    },
  };
  writeHandToFile(tableId, { ...hand, ...change });
  Store.recordPlayerTableActivity(
    playerIds.map((playerId) => ({
      playerId,
      tableId,
      tournamentId,
      lastHandNumber: 7,
      lastPlayedAt: hand.start_date_utc,
    })),
  );
}
