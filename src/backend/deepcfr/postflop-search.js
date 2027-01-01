import fs from "node:fs";
import { actionLikelihoods } from "./blueprint-play.js";
import { estimateHuFlopLeafRanges, refineFlopProbs } from "./flop-search.js";
import { recallOwnPlay, rememberDecision } from "./own-play.js";
import { estimatePreflopRanges } from "./preflop-ranges.js";
import { estimateHuPreflopLeafRanges } from "./preflop-search.js";
import { rewindToAction } from "./replay.js";
import { refineRiverProbs } from "./river-search.js";
import {
  identifyFlopSubgame,
  identifyRiverSubgame,
  identifyTurnSubgame,
} from "./river-tree.js";
import { loadRnadModelFromBuffer } from "./rnad-model.js";
import { estimateHuTurnLeafRanges, refineTurnProbs } from "./turn-search.js";

/**
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./prize-money.js").Stakes} Stakes
 */

/** How our blueprint plays the flop and the turn once two players are left. */
const PLAY_NET = loadRnadModelFromBuffer(
  fs.readFileSync(new URL("./postflop-play-net.rnad", import.meta.url)),
);

/** @param {Stakes} stakes @param {NLHEState} state @param {1 | 2} street @param {number} actionIdx @param {import("./river-ranges.js").ComboPairs} combos */
function copiedBlueprintPlay(stakes, state, street, actionIdx, combos) {
  const { sim, rec } = rewindToAction(state, street, actionIdx);
  return actionLikelihoods(PLAY_NET, sim, rec, combos, stakes.pressure);
}

/** @param {Stakes} stakes @returns {import("./cfv-search.js").PlayKnowledge} */
export function knowledgeFor(stakes) {
  return {
    own: recallOwnPlay((earlier, choices) =>
      refinePostflopProbs(earlier, choices, stakes),
    ),
    opponent: (...action) => copiedBlueprintPlay(stakes, ...action),
  };
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Stakes} stakes */
function solvePostflopProbs(state, legal, stakes) {
  const info =
    identifyFlopSubgame(state) ??
    identifyTurnSubgame(state) ??
    identifyRiverSubgame(state);
  if (!info) return undefined;
  const { seats, actingSeat } = info;
  const preflopRanges =
    estimateHuPreflopLeafRanges(state) ??
    estimatePreflopRanges(state, seats, actingSeat, stakes);
  if (state.street === 1) return refineFlopProbs(state, legal, preflopRanges);
  const knowledge = knowledgeFor(stakes);
  const huFlopLeaf = estimateHuFlopLeafRanges(state, preflopRanges, knowledge);
  if (state.street === 2) {
    return refineTurnProbs(state, legal, preflopRanges, huFlopLeaf);
  }
  const huTurnLeaf = estimateHuTurnLeafRanges(state, huFlopLeaf, knowledge);
  return refineRiverProbs(state, legal, preflopRanges, huTurnLeaf);
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Stakes} stakes @returns {import("./river-search.js").SolvedDecision | undefined} */
export function refinePostflopProbs(state, legal, stakes) {
  return rememberDecision(state, stakes, () =>
    solvePostflopProbs(state, legal, stakes),
  );
}
