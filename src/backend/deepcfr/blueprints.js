import fs from "node:fs";
import path from "node:path";
import { loadPolicyModel } from "./model.js";

/** @typedef {import("./model.js").BlueprintFor} BlueprintFor */

const MOST_SHORT_HANDED_PLAYERS = 4;

/**
 * @param {string} location - One model for every table, or a folder of specialists
 * @returns {BlueprintFor}
 */
export function loadBlueprints(location) {
  if (!fs.statSync(location).isDirectory()) {
    const model = loadPolicyModel(location);
    return () => model;
  }
  /** @param {string} game */
  const load = (game) => ({
    shortHanded: loadPolicyModel(path.join(location, `${game}-short.rnad`)),
    fullTable: loadPolicyModel(path.join(location, `${game}.rnad`)),
  });
  const cash = load("cash");
  const tournament = load("tournament");
  return ({ players, isTournament }) => {
    const game = isTournament ? tournament : cash;
    return players <= MOST_SHORT_HANDED_PLAYERS
      ? game.shortHanded
      : game.fullTable;
  };
}
