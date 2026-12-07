import { toCents } from "./to-cents.js";

/**
 * @typedef {import("../../id.js").Id} Id
 * @typedef {import("../types.js").Cents} Cents
 * @typedef {import("./index.js").OHHHand} OHHHand
 * @typedef {{ actions: Array<{ player_id: Id, action: string, amount?: number }> }} BettingRound
 * @typedef {(typeof CONTRIBUTION_ACTION_TAGS)[number]} ContributionActionTag
 */

const INCREMENTAL_TAGS = /** @type {const} */ ([
  "Post SB",
  "Post BB",
  "Post Ante",
]);
const CUMULATIVE_TAGS = /** @type {const} */ (["Bet", "Raise", "Call"]);
export const CONTRIBUTION_ACTION_TAGS = [
  ...INCREMENTAL_TAGS,
  ...CUMULATIVE_TAGS,
];

/** @type {Set<string>} */
export const incrementalContributionActions = new Set(INCREMENTAL_TAGS);
/** @type {Set<string>} */
export const cumulativeContributionActions = new Set(CUMULATIVE_TAGS);

/**
 * @param {string} action
 * @returns {action is ContributionActionTag}
 */
export function isContributionActionTag(action) {
  return (
    incrementalContributionActions.has(action) ||
    cumulativeContributionActions.has(action)
  );
}

/**
 * Builds contributions from incremental forced bets and cumulative betting
 * actions. OHH Bet/Raise/Call amounts store the player's total committed for
 * the round, while posted blinds and antes are individual increments.
 * @param {BettingRound[]} rounds
 * @param {(amount: number) => Cents} [normalizeAmount] - Converts input amounts to cents; defaults to OHH dollars.
 * @returns {Map<string, Cents>}
 */
export function buildContributionsByPlayer(rounds, normalizeAmount = toCents) {
  /** @type {Map<string, Cents>} */
  const contributions = new Map();

  for (const round of rounds) {
    addRoundContributions(round, contributions, normalizeAmount);
  }

  return contributions;
}

/**
 * @param {Cents} total
 * @param {Cents} delta
 * @param {string} label
 * @returns {Cents}
 */
export function addSafeCents(total, delta, label) {
  const sum = total + delta;
  if (!Number.isSafeInteger(sum)) throw new Error(`${label} overflow`);
  return sum;
}

/**
 * @param {Map<Id, Cents>} contributions
 * @param {Map<Id, Cents>} roundTotals
 * @param {{ player_id: Id, action: ContributionActionTag }} entry
 * @param {Cents} actionAmount
 * @param {boolean} [rejectDecrease]
 */
export function recordContributionAction(
  contributions,
  roundTotals,
  entry,
  actionAmount,
  rejectDecrease = false,
) {
  const incremental = incrementalContributionActions.has(entry.action);
  const previousTotal = roundTotals.get(entry.player_id) ?? 0;
  if (!incremental && rejectDecrease && actionAmount < previousTotal) {
    throw new Error(
      `action ${entry.action} (${actionAmount}) decreases commitment (${previousTotal}) for ${entry.player_id}`,
    );
  }
  const delta = incremental
    ? actionAmount
    : Math.max(0, actionAmount - previousTotal);
  const label = `contribution for player ${entry.player_id}`;
  roundTotals.set(
    entry.player_id,
    incremental
      ? addSafeCents(previousTotal, actionAmount, label)
      : Math.max(previousTotal, actionAmount),
  );
  contributions.set(
    entry.player_id,
    addSafeCents(contributions.get(entry.player_id) ?? 0, delta, label),
  );
}

/**
 * @param {BettingRound} round
 * @param {Map<string, Cents>} contributions
 * @param {(amount: number) => Cents} normalizeAmount
 */
function addRoundContributions(round, contributions, normalizeAmount) {
  /** @type {Map<string, Cents>} */
  const roundTotals = new Map();

  for (const action of round.actions) {
    if (!isContributionActionTag(action.action)) {
      continue;
    }
    if (typeof action.amount !== "number") {
      throw new Error(
        `Contribution action ${action.action} is missing an amount for player: ${action.player_id}`,
      );
    }

    recordContributionAction(
      contributions,
      roundTotals,
      { player_id: action.player_id, action: action.action },
      normalizeAmount(action.amount),
    );
  }
}

/**
 * Calculates a player's net result (winnings - contributions)
 * @param {OHHHand} hand
 * @param {string} playerId
 * @returns {Cents}
 */
export function calculateNetResult(hand, playerId) {
  const contributions =
    buildContributionsByPlayer(hand.rounds).get(playerId) ?? 0;

  let winnings = 0;
  for (const pot of hand.pots) {
    for (const win of pot.player_wins) {
      if (win.player_id === playerId) {
        winnings += toCents(win.win_amount);
      }
    }
  }

  return winnings - contributions;
}
