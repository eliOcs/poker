/**
 * Hand history fixtures for the phg-history component. The hand, its view
 * and its replay come from the server's own code, as the history API sends
 * them, so they match what players see.
 */

import {
  filterHandForPlayer,
  getHandSummary,
  getHandView,
} from "../../../src/backend/poker/hand-history/view.js";
import { getHandReplay } from "../../../src/backend/poker/hand-history/replay.js";
import {
  coveredAllInHand,
  foldedOnFlopHand,
  foldedPreflopHand,
  showdownHand,
  sidePotHand,
} from "./history-hands.js";

/**
 * What the history API answers for a recorded hand.
 * @param {object} ohhHand - As stored, amounts in dollars
 * @param {string} [playerId] - The player asking
 */
export function handResponse(ohhHand, playerId = "player1") {
  const hand = filterHandForPlayer(ohhHand, playerId);
  const view = getHandView(hand, playerId);
  return { hand, view, replay: getHandReplay(hand, playerId, view) };
}

export {
  coveredAllInHand,
  foldedOnFlopHand,
  foldedPreflopHand,
  showdownHand,
  sidePotHand,
};

/** Alice wins when Bob folds on the flop. */
export const foldedOnFlop = handResponse(foldedOnFlopHand);

/** Alice loses to Bob's two pair at showdown. */
export const showdown = handResponse(showdownHand);

/**
 * The hand list entry the history API gives for a recorded hand.
 * @param {object} ohhHand - As stored, amounts in dollars
 * @param {string} [playerId] - The player asking
 */
export function handSummary(ohhHand, playerId = "player1") {
  return getHandSummary(ohhHand, playerId);
}

/** Alice's first three hands: a win, a loss at showdown, a win. */
export function createMockHandList() {
  return [foldedOnFlopHand, showdownHand, foldedPreflopHand].map((hand) =>
    handSummary(hand),
  );
}
