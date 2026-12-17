/**
 * UI Catalog Test Cases - Extended Hand History States
 *
 * Contains larger, multi-player hand history test cases.
 * Separated from test-cases-history.js to keep file sizes under 500 lines.
 */

import { handResponse, handSummary } from "/fixtures.js";
import {
  catalogSecondHand,
  catalogShowdownLoseHand,
} from "/catalog-history-hands.js";
import { historyView, recordedHandView } from "../test-cases-history.js";

/**
 * A hand list entry for a hand the case does not open.
 * @param {object} summary
 */
function createHandListItem(summary) {
  return {
    game_number: `test123-${summary.hand_number}`,
    was_dealt: true,
    ...summary,
  };
}

// === EXTENDED HISTORY TEST CASES ===

export const HISTORY_EXTENDED_TEST_CASES = {
  "history-showdown-lose": () => recordedHandView(catalogShowdownLoseHand),

  "history-multiple-hands": () =>
    historyView({
      handNumber: 2,
      playerId: "player1",
      handList: [
        createHandListItem({
          hand_number: 1,
          hole_cards: ["Ah", "Kh"],
          pot: 150,
          is_winner: true,
          net_result: 75,
          winner_hole_cards: ["Ah", "Kh"],
        }),
        handSummary(catalogSecondHand),
        createHandListItem({
          hand_number: 3,
          hole_cards: ["Qc", "Qd"],
          pot: 350,
          is_winner: true,
          net_result: 175,
          winner_hole_cards: ["Qc", "Qd"],
        }),
        createHandListItem({
          hand_number: 4,
          hole_cards: ["Jc", "Ts"],
          pot: 100,
          is_winner: false,
          net_result: -50,
          winner_hole_cards: ["Ah", "Ac"],
        }),
        createHandListItem({
          hand_number: 5,
          hole_cards: ["9h", "9s"],
          pot: 500,
          is_winner: true,
          net_result: 250,
          winner_hole_cards: ["9h", "9s"],
        }),
        createHandListItem({
          hand_number: 6,
          hole_cards: ["Ac", "Kd"],
          pot: 300,
          is_winner: false,
          net_result: -150,
          winner_hole_cards: ["Qs", "Qd"],
        }),
        createHandListItem({
          hand_number: 7,
          hole_cards: ["Th", "Td"],
          pot: 400,
          is_winner: true,
          net_result: 200,
          winner_hole_cards: ["Th", "Td"],
        }),
        createHandListItem({
          hand_number: 8,
          hole_cards: ["5d", "5c"],
          pot: 250,
          is_winner: false,
          net_result: -125,
          winner_hole_cards: ["As", "Jd"],
        }),
        createHandListItem({
          hand_number: 9,
          hole_cards: ["Ah", "Jh"],
          pot: 600,
          is_winner: true,
          net_result: 300,
          winner_hole_cards: ["Ah", "Jh"],
        }),
        createHandListItem({
          hand_number: 10,
          hole_cards: ["8s", "7s"],
          pot: 450,
          is_winner: false,
          net_result: -225,
          winner_hole_cards: ["Kd", "Kc"],
        }),
        createHandListItem({
          hand_number: 11,
          hole_cards: ["Ks", "Qd"],
          pot: 350,
          is_winner: true,
          net_result: 175,
          winner_hole_cards: ["Ks", "Qd"],
        }),
        createHandListItem({
          hand_number: 12,
          hole_cards: ["6h", "6d"],
          pot: 500,
          is_winner: false,
          net_result: -250,
          winner_hole_cards: ["As", "Qs"],
        }),
        createHandListItem({
          hand_number: 13,
          hole_cards: ["Ad", "Td"],
          pot: 200,
          is_winner: true,
          net_result: 100,
          winner_hole_cards: ["Ad", "Td"],
        }),
        createHandListItem({
          hand_number: 14,
          hole_cards: ["4h", "4c"],
          pot: 300,
          is_winner: false,
          net_result: -150,
          winner_hole_cards: ["Ks", "Jc"],
        }),
        createHandListItem({
          hand_number: 15,
          hole_cards: ["Jh", "Ts"],
          pot: 800,
          is_winner: true,
          net_result: 400,
          winner_hole_cards: ["Jh", "Ts"],
        }),
      ],
      ...handResponse(catalogSecondHand),
    }),
};

export const HISTORY_EXTENDED_IDS = [
  "history-showdown-lose",
  "history-multiple-hands",
];
