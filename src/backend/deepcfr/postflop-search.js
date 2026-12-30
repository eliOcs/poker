import { estimateHuFlopLeafRanges, refineFlopProbs } from "./flop-search.js";
import { recallOwnPlay, rememberDecision } from "./own-play.js";
import { estimatePreflopRanges } from "./preflop-ranges.js";
import { estimateHuPreflopLeafRanges } from "./preflop-search.js";
import { refineRiverProbs } from "./river-search.js";
import {
  identifyFlopSubgame,
  identifyRiverSubgame,
  identifyTurnSubgame,
} from "./river-tree.js";
import { estimateHuTurnLeafRanges, refineTurnProbs } from "./turn-search.js";

/**
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} Pressure
 */

/** @param {Pressure} pressure */
export function ownPlayUnder(pressure) {
  return recallOwnPlay((earlier, choices) =>
    refinePostflopProbs(earlier, choices, pressure),
  );
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Pressure} pressure */
function solvePostflopProbs(state, legal, pressure) {
  const info =
    identifyFlopSubgame(state) ??
    identifyTurnSubgame(state) ??
    identifyRiverSubgame(state);
  if (!info) return undefined;
  const { seats, actingSeat } = info;
  const preflopRanges =
    estimateHuPreflopLeafRanges(state) ??
    estimatePreflopRanges(state, seats, actingSeat, pressure);
  if (state.street === 1) return refineFlopProbs(state, legal, preflopRanges);
  const ownPlay = ownPlayUnder(pressure);
  const huFlopLeaf = estimateHuFlopLeafRanges(state, preflopRanges, ownPlay);
  if (state.street === 2) {
    return refineTurnProbs(state, legal, preflopRanges, huFlopLeaf);
  }
  const huTurnLeaf = estimateHuTurnLeafRanges(state, huFlopLeaf, ownPlay);
  return refineRiverProbs(state, legal, preflopRanges, huTurnLeaf);
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Pressure} pressure @returns {import("./river-search.js").SolvedDecision | undefined} */
export function refinePostflopProbs(state, legal, pressure) {
  return rememberDecision(state, pressure, () =>
    solvePostflopProbs(state, legal, pressure),
  );
}
