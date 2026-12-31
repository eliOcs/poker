import { canonicalizeCards } from "./cards.js";
import { mapRecordedActionId } from "./river-range-net.js";
import {
  encodeHistory,
  forwardRnadPolicyLogits,
  softmax,
} from "./rnad-model.js";
import { computeLegalActions, perSeat } from "./state.js";
import { atCard, atF32 } from "./at.js";

/**
 * @typedef {import("./river-ranges.js").ComboPairs} ComboPairs
 * @typedef {import("./rnad-model.js").RnadModel} RnadModel
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} Pressure
 */

/** Keeps hands in the range that the network wrongly thinks never take an action. */
const LIKELIHOOD_FLOOR = 0.01;

/** @param {number} p */
export function withLikelihoodFloor(p) {
  return LIKELIHOOD_FLOOR + (1 - LIKELIHOOD_FLOOR) * p;
}

/**
 * How likely a network is to take the recorded action with each hand, or
 * undefined if it never takes this action, and so cannot tell who would.
 * @param {RnadModel} net
 * @param {NLHEState} sim - Just before the action
 * @param {import("./state.js").ActionRecord} rec
 * @param {ComboPairs} hands
 * @param {Pressure} pressure
 */
export function actionLikelihoods(net, sim, rec, hands, pressure) {
  const legal = computeLegalActions(sim);
  const takenId = mapRecordedActionId(rec, legal);
  const taken = legal.findIndex(({ actionId }) => actionId === takenId);
  if (taken < 0) return undefined;
  const history = encodeHistory(net, sim);
  /** @param {import("./state.js").HoleCards} hand */
  const likelihood = (hand) => {
    const hole = perSeat(sim, (seat) =>
      seat === rec.seat ? hand : sim.hole[seat],
    );
    const logits = forwardRnadPolicyLogits(
      net,
      { ...sim, hole },
      legal,
      pressure,
      history,
    );
    const probs = softmax(
      Float32Array.from(legal, ({ actionId }) => atF32(logits, actionId)),
    );
    return withLikelihoodFloor(atF32(probs, taken));
  };
  /** The network reads suits only by their pattern. @type {Map<string, number>} */
  const byPattern = new Map();
  return Float32Array.from({ length: hands.count }, (_, i) => {
    /** @type {import("./state.js").HoleCards} */
    const hand = [atCard(hands.c0, i), atCard(hands.c1, i)];
    const pattern = canonicalizeCards(hand, sim.board, sim.street).join();
    const known = byPattern.get(pattern) ?? likelihood(hand);
    byPattern.set(pattern, known);
    return known;
  });
}
