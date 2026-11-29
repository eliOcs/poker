import { getRank, getSuit } from "./deck.js";

/**
 * @typedef {import('./deck.js').Card} Card
 * @typedef {import('./deck.js').Rank} Rank
 * @typedef {import('./deck.js').Suit} Suit
 *
 * @typedef {{ A: "K" | LowerRanks["K"], K: "Q" | LowerRanks["Q"], Q: "J" | LowerRanks["J"], J: "T" | LowerRanks["T"], T: "9" | LowerRanks["9"], "9": "8" | LowerRanks["8"], "8": "7" | LowerRanks["7"], "7": "6" | LowerRanks["6"], "6": "5" | LowerRanks["5"], "5": "4" | LowerRanks["4"], "4": "3" | LowerRanks["3"], "3": "2", "2": never }} LowerRanks
 *
 * Hole cards up to suits, higher rank first, such as "AA", "AKs" or "AKo"
 * @typedef {{[R in Rank]: `${R}${R}` | `${R}${LowerRanks[R]}${'s' | 'o'}`}[Rank]} StartingHand
 */

const RANKS_HIGH_FIRST = /** @type {Rank[]} */ ([..."AKQJT98765432"]);
/** Starting hands are written with these suits, and mapped to the real ones. */
const SUITS = /** @type {Suit[]} */ (["s", "h", "d", "c"]);

/**
 * @param {Rank} rank
 * @returns {number}
 */
function rankIndex(rank) {
  return RANKS_HIGH_FIRST.indexOf(rank);
}

/**
 * @param {Rank} high
 * @param {Rank} low - Not above `high`
 * @param {boolean} suited
 * @returns {StartingHand}
 */
function startingHand(high, low, suited) {
  const kind = high === low ? "" : suited ? "s" : "o";
  return /** @type {StartingHand} */ (`${high}${low}${kind}`);
}

/**
 * Every starting hand, with the hole cards it is stored with.
 * @returns {{ hand: StartingHand, cards: [Card, Card] }[]}
 */
export function startingHands() {
  return RANKS_HIGH_FIRST.flatMap((high, highIndex) =>
    RANKS_HIGH_FIRST.slice(highIndex).flatMap(
      /** @returns {{ hand: StartingHand, cards: [Card, Card] }[]} */ (low) =>
        high === low
          ? [
              {
                hand: startingHand(high, low, false),
                cards: [`${high}s`, `${low}h`],
              },
            ]
          : [
              {
                hand: startingHand(high, low, true),
                cards: [`${high}s`, `${low}s`],
              },
              {
                hand: startingHand(high, low, false),
                cards: [`${high}s`, `${low}h`],
              },
            ],
    ),
  );
}

/**
 * @param {[Card, Card]} holeCards
 * @returns {{ hand: StartingHand, suitMap: Map<Suit, Suit> }} The starting hand, and how its stored suits map to the real ones
 */
export function toStartingHand([first, second]) {
  const [high, low] =
    rankIndex(getRank(first)) <= rankIndex(getRank(second))
      ? [first, second]
      : [second, first];
  const suited = getSuit(high) === getSuit(low);
  const hand = startingHand(getRank(high), getRank(low), suited);
  /** @type {Suit[]} */
  const realSuits = suited ? [getSuit(high)] : [getSuit(high), getSuit(low)];
  /** @type {Suit[]} */
  const storedSuits = suited ? ["s"] : ["s", "h"];
  const allRealSuits = [
    ...realSuits,
    ...SUITS.filter((suit) => !realSuits.includes(suit)),
  ];
  const allStoredSuits = [
    ...storedSuits,
    ...SUITS.filter((suit) => !storedSuits.includes(suit)),
  ];
  /** @type {Map<Suit, Suit>} */
  const suitMap = new Map();
  allStoredSuits.forEach((suit, index) => {
    suitMap.set(suit, /** @type {Suit} */ (allRealSuits[index]));
  });
  return { hand, suitMap };
}
