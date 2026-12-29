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
  /** @param {string} name */
  const loadWhenPlayed = (name) => {
    /** @type {import("./model.js").BlueprintModel | undefined} */
    let model;
    return () =>
      (model ??= loadPolicyModel(path.join(location, `${name}.rnad`)));
  };
  const cash = loadWhenPlayed("cash");
  const cashShort = loadWhenPlayed("cash-short");
  const tournament = loadWhenPlayed("tournament");
  const tournamentShort = loadWhenPlayed("tournament-short");
  return ({ players, isTournament }) => {
    const isShort = players <= MOST_SHORT_HANDED_PLAYERS;
    if (isTournament) return isShort ? tournamentShort() : tournament();
    return isShort ? cashShort() : cash();
  };
}
