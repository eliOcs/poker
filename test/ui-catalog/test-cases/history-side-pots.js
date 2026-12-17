/**
 * UI Catalog Test Cases - A hand history with a side pot and an uncalled bet
 */

import { sidePotHand } from "/fixtures.js";
import { recordedHandView } from "../test-cases-history.js";

export const HISTORY_SIDE_POT_TEST_CASES = {
  "history-side-pots": () => recordedHandView(sidePotHand),
};

export const HISTORY_SIDE_POT_IDS = Object.keys(HISTORY_SIDE_POT_TEST_CASES);
