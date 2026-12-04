import { getRank, getSuit } from "./deck.js";
import { startingHands, toStartingHand } from "./starting-hands.js";
import TABLE from "./preflop-river-outcomes.json" with { type: "json" };

/**
 * @typedef {import('./deck.js').Card} Card
 * @typedef {import('./deck.js').Rank} Rank
 * @typedef {import('./deck.js').Suit} Suit
 * @typedef {import('./hand-rankings.js').HandName} HandName
 * @typedef {import('./river-outcomes.js').ExampleCard} ExampleCard
 * @typedef {import('./river-outcomes.js').RiverOutcomes} RiverOutcomes
 * @typedef {import('./river-outcomes.js').RiverOutcome} RiverOutcome
 * @typedef {import('./starting-hands.js').StartingHand} StartingHand
 */

/** Five board cards out of the 50 the player does not hold: 50 choose 5. */
const PREFLOP_RUNOUTS = 2_118_760;

/** @type {HandName[]} */
const HAND_NAMES = [
  "royal flush",
  "straight flush",
  "4 of a kind",
  "full house",
  "flush",
  "straight",
  "3 of a kind",
  "2 pair",
  "pair",
  "high card",
];

/**
 * How formatExampleCard writes each kind of example card. The patterns admit
 * only valid ranks and suits, so a match can be read as such.
 * @type {[RegExp, (value: string) => ExampleCard][]}
 */
const EXAMPLE_CARD_FORMATS = [
  [/^()\?$/, () => ({ kind: "any" })],
  [
    /^([2-9TJQKA][shdc])$/,
    (card) => ({ kind: "dealt", card: /** @type {Card} */ (card) }),
  ],
  [
    /^([2-9TJQKA][shdc])!$/,
    (card) => ({ kind: "needed", card: /** @type {Card} */ (card) }),
  ],
  [
    /^([2-9TJQKA])\?$/,
    (rank) => ({ kind: "rank", rank: /** @type {Rank} */ (rank) }),
  ],
  [
    /^\?([shdc])$/,
    (suit) => ({ kind: "suit", suit: /** @type {Suit} */ (suit) }),
  ],
];

/**
 * @param {string} text - As written by formatExampleCard
 * @returns {ExampleCard}
 */
function parseExampleCard(text) {
  for (const [pattern, parse] of EXAMPLE_CARD_FORMATS) {
    const value = pattern.exec(text)?.[1];
    if (value !== undefined) return parse(value);
  }
  throw new Error(`Invalid example card in preflop table: ${text}`);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === "object" && Boolean(value) && !Array.isArray(value);
}

/**
 * @param {string} name
 * @returns {name is HandName}
 */
function isHandName(name) {
  return HAND_NAMES.includes(/** @type {HandName} */ (name));
}

/**
 * Before the flop only the hole cards are dealt, and a card still needed
 * cannot be one of them.
 * @param {ExampleCard[]} example
 * @param {[Card, Card]} holeCards
 * @returns {boolean}
 */
function fitsHoleCards(example, holeCards) {
  const wholeCards = example.flatMap((card) =>
    card.kind === "dealt" || card.kind === "needed" ? [card.card] : [],
  );
  return (
    new Set(wholeCards).size === wholeCards.length &&
    example.every((card) =>
      card.kind === "dealt"
        ? holeCards.includes(card.card)
        : card.kind !== "needed" || !holeCards.includes(card.card),
    )
  );
}

/**
 * @param {unknown} outcome
 * @param {[Card, Card]} holeCards
 * @param {string} where - For the error message
 * @returns {RiverOutcome}
 */
function parseOutcome(outcome, holeCards, where) {
  if (
    !isRecord(outcome) ||
    !Number.isInteger(outcome.runouts) ||
    Number(outcome.runouts) <= 0 ||
    typeof outcome.example !== "string"
  ) {
    throw new Error(`Invalid preflop table entry: ${where}`);
  }
  const example = outcome.example.split(" ").map(parseExampleCard);
  if (example.length !== 5 || !fitsHoleCards(example, holeCards)) {
    throw new Error(`Invalid preflop table example: ${where}`);
  }
  return { runouts: Number(outcome.runouts), example };
}

/**
 * @param {unknown} outcomes
 * @param {StartingHand} hand
 * @param {[Card, Card]} holeCards - The cards the table stores the hand with
 * @returns {RiverOutcomes}
 */
function parseStartingHand(outcomes, hand, holeCards) {
  if (!isRecord(outcomes)) throw new Error(`Preflop table lacks ${hand}`);
  /** @type {Partial<Record<HandName, RiverOutcome>>} */
  const hands = {};
  let runouts = 0;
  for (const [name, outcome] of Object.entries(outcomes)) {
    if (!isHandName(name)) {
      throw new Error(`Unknown hand in preflop table: ${hand} ${name}`);
    }
    const parsed = parseOutcome(outcome, holeCards, `${hand} ${name}`);
    hands[name] = parsed;
    runouts += parsed.runouts;
  }
  if (runouts !== PREFLOP_RUNOUTS) {
    throw new Error(`Preflop table runouts do not add up for ${hand}`);
  }
  return { runouts, hands };
}

/**
 * @param {unknown} table
 * @returns {Map<StartingHand, RiverOutcomes>}
 */
export function parsePreflopTable(table) {
  if (!isRecord(table)) throw new Error("Preflop table is not an object");
  return new Map(
    startingHands().map(({ hand, cards }) => [
      hand,
      parseStartingHand(table[hand], hand, cards),
    ]),
  );
}

const PREFLOP_OUTCOMES = parsePreflopTable(TABLE);

/**
 * @param {ExampleCard} card
 * @param {Map<Suit, Suit>} suitMap
 * @returns {ExampleCard}
 */
function withRealSuit(card, suitMap) {
  /** @param {Suit} suit */
  const realSuit = (suit) => /** @type {Suit} */ (suitMap.get(suit));
  switch (card.kind) {
    case "dealt":
    case "needed":
      return {
        kind: card.kind,
        card: `${getRank(card.card)}${realSuit(getSuit(card.card))}`,
      };
    case "suit":
      return { kind: "suit", suit: realSuit(card.suit) };
    default:
      return card;
  }
}

/**
 * The river outcomes of hole cards before the flop, looked up because
 * enumerating two million runouts takes seconds.
 * @param {[Card, Card]} holeCards
 * @returns {RiverOutcomes}
 */
export function preflopRiverOutcomes(holeCards) {
  const { hand, suitMap } = toStartingHand(holeCards);
  const stored = /** @type {RiverOutcomes} */ (PREFLOP_OUTCOMES.get(hand));
  /** @type {Partial<Record<HandName, RiverOutcome>>} */
  const hands = {};
  for (const name of HAND_NAMES) {
    const outcome = stored.hands[name];
    if (!outcome) continue;
    hands[name] = {
      runouts: outcome.runouts,
      example: outcome.example.map((card) => withRealSuit(card, suitMap)),
    };
  }
  return { runouts: stored.runouts, hands };
}
