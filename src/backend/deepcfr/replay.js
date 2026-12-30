import {
  applyConcreteActionInPlace,
  computeLegalActions,
  dealInitialState,
} from "./state.js";
import { at } from "./at.js";

/** @typedef {import("./state.js").NLHEState} NLHEState */

/**
 * Goes back to just before one of the actions of a street.
 * @param {NLHEState} state
 * @param {1 | 2} street
 * @param {number} actionIdx - Among the actions of that street
 */
export function rewindToAction(state, street, actionIdx) {
  const { button, initialStacks, hole, board, history } = state;
  const first = history.findIndex((rec) => rec.street === street);
  const sim = dealInitialState(button, initialStacks, hole, board);
  for (const { action } of history.slice(0, first + actionIdx)) {
    applyConcreteActionInPlace(sim, action);
  }
  return {
    sim,
    legal: computeLegalActions(sim),
    rec: at(history, first + actionIdx),
  };
}
