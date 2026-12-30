import { ALL_CARD_IDS } from "../../src/backend/deepcfr/cards.js";
import { prizePressure } from "../../src/backend/deepcfr/prize-money.js";
import {
  forwardRnadPolicyLogits,
  softmax,
} from "../../src/backend/deepcfr/rnad-model.js";
import {
  applyConcreteActionInPlace,
  computeLegalActions,
  dealInitialState,
  perSeat,
} from "../../src/backend/deepcfr/state.js";

/**
 * @typedef {import("../../src/backend/deepcfr/rnad-model.js").RnadModel} RnadModel
 * @typedef {import("../../src/backend/deepcfr/cards.js").CardId} CardId
 * @typedef {import("../../src/backend/deepcfr/state.js").LegalAction} LegalAction
 * @typedef {import("../../src/backend/deepcfr/state.js").NLHEState} NLHEState
 * @typedef {import("../../src/backend/deepcfr/state.js").SeatIndex} SeatIndex
 * @typedef {() => number} Random
 */

const PRIZES = { prizes: [50, 30, 20], others: [3000, 3000, 3000] };

/** @param {Random} random */
function dealTable(random) {
  const players = 3 + Math.floor(random() * 7);
  const table = { numSeats: players > 6 ? 9 : 6 };
  // From 5 to 200 big blinds, short stacks as often as deep ones.
  const stacks = perSeat(table, (seat) =>
    seat < players ? Math.round(500 * 40 ** random()) : 0,
  );
  const deck = ALL_CARD_IDS.map((card) => ({ card, order: random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ card }) => card);
  const deal = () => /** @type {CardId} */ (deck.pop());
  const button = /** @type {SeatIndex} */ (Math.floor(random() * players));
  const state = dealInitialState(
    button,
    stacks,
    perSeat(table, () => [deal(), deal()]),
    [deal(), deal(), deal(), deal(), deal()],
  );
  const pressure = prizePressure(stacks, random() < 0.5 ? PRIZES : undefined);
  return { state, pressure };
}

/** @param {number[]} probs @param {Random} random */
function draw(probs, random) {
  let left = random();
  const drawn = probs.findIndex((p) => (left -= p) < 0);
  return Math.max(drawn, 0);
}

/** @param {LegalAction | undefined} action */
function played(action) {
  if (action?.kind === "raise") {
    return /** @type {const} */ ({ kind: "raise", to: action.raiseTo });
  }
  return /** @type {const} */ ({
    kind: action?.kind === "fold" ? "fold" : "call",
  });
}

/** @param {NLHEState} state */
function hasTwoPlayersLeft({ seats }) {
  return seats.filter(({ kind }) => kind !== "folded").length === 2;
}

/** The play that each copy learned. */
export const COPIED_PLAY = {
  /** @param {NLHEState} state */
  preflop: ({ street }) => street === 0,
  /** @param {NLHEState} state */
  twoLeft: (state) =>
    (state.street === 1 || state.street === 2) && hasTwoPlayersLeft(state),
};

/**
 * How often two models choose the same in one part of the game, in hands that
 * the first one plays against itself with 3 to 9 players, for chips and for
 * prizes.
 * @param {RnadModel} model
 * @param {RnadModel} copy
 * @param {(state: NLHEState) => boolean} isCopied
 * @param {number} decisions
 * @param {Random} random
 */
export function copyAgreement(model, copy, isCopied, decisions, random) {
  let agreed = 0;
  let counted = 0;
  let { state, pressure } = dealTable(random);
  while (counted < decisions) {
    const legal = computeLegalActions(state);
    const [ours = [], theirs = []] = [model, copy].map((net) => {
      const logits = forwardRnadPolicyLogits(net, state, legal, pressure);
      const scores = legal.map(({ actionId }) => logits[actionId] ?? 0);
      return Array.from(softmax(Float32Array.from(scores)));
    });
    if (isCopied(state)) {
      counted += 1;
      agreed += ours.reduce(
        (sum, p, a) => sum + Math.min(p, theirs[a] ?? 0),
        0,
      );
    }
    applyConcreteActionInPlace(state, played(legal[draw(ours, random)]));
    if (state.street === 3 || state.phase.kind === "terminal") {
      ({ state, pressure } = dealTable(random));
    }
  }
  return agreed / decisions;
}
