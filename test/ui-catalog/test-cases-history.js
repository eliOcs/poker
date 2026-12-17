/**
 * UI Catalog Test Cases - Hand History States
 *
 * Separated from main test-cases.js to keep file sizes manageable.
 */

import { renderHistoryView } from "/src/frontend/app-render.js";
import {
  createMockHandList,
  handResponse,
  handSummary,
  showdown,
} from "/fixtures.js";
import {
  catalogPreflopFoldHand,
  catalogShowdownWinHand,
} from "/catalog-history-hands.js";
import {
  HISTORY_EXTENDED_TEST_CASES,
  HISTORY_EXTENDED_IDS,
} from "./test-cases/history-extended.js";
import {
  HISTORY_SIDE_POT_TEST_CASES,
  HISTORY_SIDE_POT_IDS,
} from "./test-cases/history-side-pots.js";

// History component wrapper
export function historyView(props) {
  return renderHistoryView(
    {
      _historyListTask: {
        value: { hands: props.handList || [], playerId: props.playerId },
      },
      _historyHandTask: {
        value: { hand: props.hand, view: props.view, replay: props.replay },
      },
      _historyHandNumber: props.handNumber,
    },
    { tableId: props.gameId || "test123" },
  );
}

/**
 * The history page showing one recorded hand.
 * @param {object} ohhHand
 */
export const recordedHandView = (ohhHand) => {
  const summary = handSummary(ohhHand);
  return historyView({
    handNumber: summary.hand_number,
    playerId: "player1",
    handList: [summary],
    ...handResponse(ohhHand),
  });
};

/** Hand two of the mock hand list, which Alice lost at showdown. */
const replayView = () =>
  historyView({
    handNumber: 2,
    playerId: "player1",
    handList: createMockHandList(),
    ...showdown,
  });

// === HISTORY TEST CASES ===

const BASE_HISTORY_TEST_CASES = {
  "history-empty": () => historyView({ handList: [] }),

  "history-preflop-fold": () => recordedHandView(catalogPreflopFoldHand),
  "history-showdown-win": () => recordedHandView(catalogShowdownWinHand),
  "history-replay-start": replayView,
  "history-replay-mid-action": replayView,
  "history-replay-final": replayView,
};

// Merge base and extended test cases
export const HISTORY_TEST_CASES = {
  ...BASE_HISTORY_TEST_CASES,
  ...HISTORY_EXTENDED_TEST_CASES,
  ...HISTORY_SIDE_POT_TEST_CASES,
};

export const HISTORY_CATEGORY = {
  name: "Hand History",
  ids: [
    "history-empty",
    "history-preflop-fold",
    "history-showdown-win",
    "history-replay-start",
    "history-replay-mid-action",
    "history-replay-final",
    ...HISTORY_EXTENDED_IDS,
    ...HISTORY_SIDE_POT_IDS,
  ],
};
