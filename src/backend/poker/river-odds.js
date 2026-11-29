import { enumerateRiverOutcomes } from "./river-outcomes.js";
import { preflopRiverOutcomes } from "./preflop-river-outcomes.js";

/**
 * @typedef {import('./deck.js').Card} Card
 * @typedef {import('./hand-rankings.js').HandName} HandName
 * @typedef {import('./river-outcomes.js').ExampleCard} ExampleCard
 * @typedef {import('./river-outcomes.js').RiverOutcome} RiverOutcome
 *
 * @typedef {object} HandOdds
 * @property {number} probability - Chance, from 0 to 1, that this is the final hand at the river
 * @property {ExampleCard[]} example - The most frequent way to make it, made cards first
 *
 * Categories missing from the record cannot happen.
 * @typedef {Partial<Record<HandName, HandOdds>>} RiverOdds
 */

/** Views are rebuilt on every broadcast, while the cards change once a street. */
const CACHE_SIZE = 256;
/** @type {Map<string, RiverOdds>} */
const cache = new Map();

/**
 * @param {[Card, Card]} holeCards
 * @param {Card[]} boardCards
 * @returns {RiverOdds}
 */
function computeRiverOdds(holeCards, boardCards) {
  const { runouts, hands } =
    boardCards.length === 0
      ? preflopRiverOutcomes(holeCards)
      : enumerateRiverOutcomes(holeCards, boardCards);
  /** @type {RiverOdds} */
  const odds = {};
  for (const [name, outcome] of /** @type {[HandName, RiverOutcome][]} */ (
    Object.entries(hands)
  )) {
    odds[name] = {
      probability: outcome.runouts / runouts,
      example: outcome.example,
    };
  }
  return odds;
}

/**
 * The chance of ending at the river with each hand category, knowing only
 * the player's own cards and the board.
 * @param {[Card, Card]} holeCards
 * @param {Card[]} boardCards
 * @returns {RiverOdds}
 */
export function riverOdds(holeCards, boardCards) {
  const key = [...holeCards, ...boardCards].join("");
  const cached = cache.get(key);
  if (cached) return cached;
  const odds = computeRiverOdds(holeCards, boardCards);
  if (cache.size >= CACHE_SIZE) {
    cache.delete(/** @type {string} */ (cache.keys().next().value));
  }
  cache.set(key, odds);
  return odds;
}
