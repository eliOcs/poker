/** @param {string} tournamentId */
export function finishedSummary(tournamentId) {
  return {
    spec_version: "1.1.5",
    site_name: "Pluton Poker",
    tournament_number: tournamentId,
    tournament_name: "Sit & Go",
    start_date_utc: "2026-04-01T12:00:00.000Z",
    end_date_utc: "2026-04-01T12:45:00.000Z",
    currency: "USD",
    buyin_amount: 5,
    fee_amount: 0,
    initial_stack: 5000,
    type: "STT",
    flags: ["SNG"],
    speed: { type: "Semi-Turbo", round_time: 900 },
    prize_pool: 10,
    player_count: 2,
    tournament_finishes_and_winnings: [
      {
        player_name: "p1",
        finish_position: 1,
        still_playing: false,
        prize: 10,
      },
      { player_name: "p2", finish_position: 2, still_playing: false, prize: 0 },
    ],
  };
}
