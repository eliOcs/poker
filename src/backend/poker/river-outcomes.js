import { create as createDeck, getRank, getSuit } from "./deck.js";

/**
 * @typedef {import('./deck.js').Card} Card
 * @typedef {import('./deck.js').Rank} Rank
 * @typedef {import('./deck.js').Suit} Suit
 * @typedef {import('./hand-rankings.js').HandName} HandName
 *
 * A card of an example hand. Cards already dealt are shown as they are. A
 * card still to come is shown only by what the hand needs from it: an exact
 * card, a rank, a suit, or nothing at all.
 * @typedef {{ kind: "dealt", card: Card }
 *   | { kind: "needed", card: Card }
 *   | { kind: "rank", rank: Rank }
 *   | { kind: "suit", suit: Suit }
 *   | { kind: "any" }} ExampleCard
 *
 * @typedef {object} RiverOutcome - One hand category the player can end with at the river
 * @property {number} runouts - How many runouts end with this category
 * @property {ExampleCard[]} example - The most frequent way to make it, made cards first
 *
 * @typedef {object} RiverOutcomes
 * @property {number} runouts - How many runouts were enumerated
 * @property {Partial<Record<HandName, RiverOutcome>>} hands - Categories that can happen
 *
 * @typedef {{ card: Card, rank: Rank, value: number, suit: Suit, dealt: boolean }} OutcomeCard
 * @typedef {OutcomeCard} C
 * @typedef {[C, C, C, C, C]} FiveCards
 * @typedef {{ name: "royal flush" | "straight flush" | "full house" | "flush" | "straight", made: FiveCards, kickers: [] }
 *   | { name: "4 of a kind" | "2 pair", made: [C, C, C, C], kickers: [C] }
 *   | { name: "3 of a kind", made: [C, C, C], kickers: [C, C] }
 *   | { name: "pair", made: [C, C], kickers: [C, C, C] }
 *   | { name: "high card", made: [C], kickers: [C, C, C, C] }} FinalHand
 */

const RANK_ORDER = "23456789TJQKA";
const ACE = 14;
const BOARD_SIZE = 5;
const HAND_SIZE = 5;

/**
 * @param {Card} card
 * @param {boolean} dealt
 * @returns {OutcomeCard}
 */
function toOutcomeCard(card, dealt) {
  const rank = getRank(card);
  return {
    card,
    rank,
    value: RANK_ORDER.indexOf(rank) + 2,
    suit: getSuit(card),
    dealt,
  };
}

/**
 * Higher ranks first; within a rank, dealt cards first, so examples show
 * what the player already has before what they still need.
 * @param {OutcomeCard} a
 * @param {OutcomeCard} b
 */
function strongestFirst(a, b) {
  return b.value - a.value || Number(b.dealt) - Number(a.dealt);
}

/**
 * @param {OutcomeCard[]} cards - Strongest first
 * @returns {FiveCards|undefined} The highest five-card straight, top card first
 */
function findStraight(cards) {
  /** @type {(OutcomeCard|undefined)[]} */
  const byValue = [];
  for (const card of cards) {
    byValue[card.value] ??= card;
  }
  byValue[1] = byValue[ACE];
  for (let high = ACE; high >= 5; high -= 1) {
    const straight = [];
    for (let value = high; value > high - HAND_SIZE; value -= 1) {
      const card = byValue[value];
      if (!card) break;
      straight.push(card);
    }
    if (straight.length === HAND_SIZE)
      return /** @type {FiveCards} */ (straight);
  }
  return undefined;
}

/**
 * @param {OutcomeCard[]} cards - Strongest first
 * @returns {OutcomeCard[][]} Cards grouped by rank, largest groups first, then higher ranks
 */
function groupByRank(cards) {
  /** @type {OutcomeCard[][]} */
  const groups = [];
  for (const card of cards) {
    const group = groups.at(-1);
    if (group?.[0]?.value === card.value) group.push(card);
    else groups.push([card]);
  }
  return groups.sort((a, b) => b.length - a.length);
}

/**
 * @param {OutcomeCard[]} cards
 * @returns {Suit|undefined}
 */
function findFlushSuit(cards) {
  /** @type {Partial<Record<Suit, number>>} */
  const counts = {};
  for (const { suit } of cards) {
    const count = (counts[suit] ?? 0) + 1;
    if (count === HAND_SIZE) return suit;
    counts[suit] = count;
  }
  return undefined;
}

/**
 * The strongest cards outside the made hand. Seven cards always leave enough.
 * @param {OutcomeCard[]} made
 * @param {OutcomeCard[]} sorted - All seven cards, strongest first
 * @param {number} count
 * @returns {OutcomeCard[]}
 */
function kickersBeside(made, sorted, count) {
  const kickers = sorted.filter((card) => !made.includes(card)).slice(0, count);
  if (kickers.length !== count) {
    throw new Error(`Expected ${count} kickers beside ${made.length} cards`);
  }
  return kickers;
}

/**
 * @typedef {object} SevenCards
 * @property {OutcomeCard[]} sorted - Strongest first
 * @property {OutcomeCard[]} suited - The cards of a suit with five or more, strongest first
 * @property {OutcomeCard[]} first - The largest group of one rank
 * @property {OutcomeCard[]} second - The next largest group of one rank
 */

/** @type {((cards: SevenCards) => FinalHand|undefined)[]} Strongest first */
const HAND_FINDERS = [
  ({ suited }) => {
    const made = findStraight(suited);
    if (!made) return undefined;
    const name = made[0].value === ACE ? "royal flush" : "straight flush";
    return { name, made, kickers: [] };
  },
  ({ first, sorted }) =>
    first.length === 4
      ? {
          name: "4 of a kind",
          made: /** @type {[C, C, C, C]} */ (first),
          kickers: /** @type {[C]} */ (kickersBeside(first, sorted, 1)),
        }
      : undefined,
  ({ first, second }) =>
    first.length === 3 && second.length >= 2
      ? {
          name: "full house",
          made: /** @type {FiveCards} */ ([...first, ...second.slice(0, 2)]),
          kickers: [],
        }
      : undefined,
  ({ suited }) =>
    suited.length >= HAND_SIZE
      ? {
          name: "flush",
          made: /** @type {FiveCards} */ (suited.slice(0, HAND_SIZE)),
          kickers: [],
        }
      : undefined,
  ({ sorted }) => {
    const made = findStraight(sorted);
    return made && { name: "straight", made, kickers: [] };
  },
  ({ first, sorted }) =>
    first.length === 3
      ? {
          name: "3 of a kind",
          made: /** @type {[C, C, C]} */ (first),
          kickers: /** @type {[C, C]} */ (kickersBeside(first, sorted, 2)),
        }
      : undefined,
  ({ first, second, sorted }) => {
    if (first.length !== 2 || second.length !== 2) return undefined;
    const made = /** @type {[C, C, C, C]} */ ([...first, ...second]);
    return {
      name: "2 pair",
      made,
      kickers: /** @type {[C]} */ (kickersBeside(made, sorted, 1)),
    };
  },
  ({ first, sorted }) =>
    first.length === 2
      ? {
          name: "pair",
          made: /** @type {[C, C]} */ (first),
          kickers: /** @type {[C, C, C]} */ (kickersBeside(first, sorted, 3)),
        }
      : undefined,
];

/**
 * @param {OutcomeCard[]} sorted - Seven cards, strongest first
 * @returns {FinalHand}
 */
function finalHand(sorted) {
  const [first, second] = groupByRank(sorted);
  const [highest] = sorted;
  if (sorted.length !== 7 || !first || !second || !highest) {
    throw new Error(`Expected seven cards, got ${sorted.length}`);
  }
  const flushSuit = findFlushSuit(sorted);
  /** @type {SevenCards} */
  const cards = {
    sorted,
    suited: sorted.filter((card) => card.suit === flushSuit),
    first,
    second,
  };
  for (const find of HAND_FINDERS) {
    const hand = find(cards);
    if (hand) return hand;
  }
  const made = /** @type {[C]} */ ([highest]);
  return {
    name: "high card",
    made,
    kickers: /** @type {[C, C, C, C]} */ (kickersBeside(made, sorted, 4)),
  };
}

/**
 * @param {OutcomeCard} card
 * @param {(card: OutcomeCard) => ExampleCard} undealt
 * @returns {ExampleCard}
 */
function exampleCard(card, undealt) {
  return card.dealt ? { kind: "dealt", card: card.card } : undealt(card);
}

/** @param {OutcomeCard} card @returns {ExampleCard} */
const neededCard = (card) => ({ kind: "needed", card: card.card });
/** @param {OutcomeCard} card @returns {ExampleCard} */
const rankOf = (card) => ({ kind: "rank", rank: card.rank });
/** @param {OutcomeCard} card @returns {ExampleCard} */
const suitOf = (card) => ({ kind: "suit", suit: card.suit });
/** @returns {ExampleCard} */
const anyCard = () => ({ kind: "any" });

/**
 * Dealt cards keep their order; cards to come follow them, since only their
 * suit or nothing about them matters.
 * @param {OutcomeCard[]} cards
 * @param {(card: OutcomeCard) => ExampleCard} undealt
 * @returns {ExampleCard[]}
 */
function dealtThenUndealt(cards, undealt) {
  return [
    ...cards.filter((card) => card.dealt),
    ...cards.filter((card) => !card.dealt),
  ].map((card) => exampleCard(card, undealt));
}

/**
 * @param {FinalHand} hand
 * @returns {{ made: ExampleCard[], kickers: ExampleCard[] }}
 */
function toExample({ name, made, kickers }) {
  switch (name) {
    case "royal flush":
    case "straight flush":
      return {
        made: made.map((card) => exampleCard(card, neededCard)),
        kickers: [],
      };
    case "flush":
      return { made: dealtThenUndealt(made, suitOf), kickers: [] };
    case "high card":
      return {
        made: [],
        kickers: dealtThenUndealt([...made, ...kickers], anyCard),
      };
    default:
      return {
        made: made.map((card) => exampleCard(card, rankOf)),
        kickers: dealtThenUndealt(kickers, anyCard),
      };
  }
}

/**
 * @param {ExampleCard[]} cards
 * @returns {string}
 */
function exampleKey(cards) {
  return cards.map(formatExampleCard).join(" ");
}

/**
 * @param {ExampleCard} card
 * @returns {string}
 */
export function formatExampleCard(card) {
  switch (card.kind) {
    case "dealt":
      return card.card;
    case "needed":
      return `${card.card}!`;
    case "rank":
      return `${card.rank}?`;
    case "suit":
      return `?${card.suit}`;
    case "any":
      return "?";
  }
}

/**
 * @param {ExampleCard} card
 * @returns {number} The rank the card shows, or 0 when it shows none
 */
function shownValue(card) {
  switch (card.kind) {
    case "dealt":
    case "needed":
      return RANK_ORDER.indexOf(getRank(card.card)) + 2;
    case "rank":
      return RANK_ORDER.indexOf(card.rank) + 2;
    default:
      return 0;
  }
}

/**
 * @param {ExampleCard[]} a
 * @param {ExampleCard[]} b
 * @returns {boolean}
 */
function showsStrongerRanks(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    const difference =
      shownValue(/** @type {ExampleCard} */ (a[i])) -
      shownValue(/** @type {ExampleCard} */ (b[i]));
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/**
 * Calls `visit` with every set of `size` cards from `cards`, reusing one array.
 * @param {OutcomeCard[]} cards
 * @param {number} size
 * @param {(chosen: OutcomeCard[]) => void} visit
 */
function forEachCombination(cards, size, visit) {
  /** @type {OutcomeCard[]} */
  const chosen = [];
  /** @param {number} start */
  const choose = (start) => {
    if (chosen.length === size) {
      visit(chosen);
      return;
    }
    for (let i = start; i <= cards.length - (size - chosen.length); i += 1) {
      chosen.push(/** @type {OutcomeCard} */ (cards[i]));
      choose(i + 1);
      chosen.pop();
    }
  };
  choose(0);
}

/**
 * Enumerates every way the board can run out and counts the player's final
 * hand category at the river. Only the player's own cards and the board are
 * known, so every other card counts as still in the deck.
 * @param {[Card, Card]} holeCards
 * @param {Card[]} boardCards
 * @returns {RiverOutcomes}
 */
export function enumerateRiverOutcomes(holeCards, boardCards) {
  const known = [...holeCards, ...boardCards];
  const dealt = known.map((card) => toOutcomeCard(card, true));
  const remaining = createDeck()
    .filter((card) => !known.includes(card))
    .map((card) => toOutcomeCard(card, false));

  /** @type {Map<HandName, Tally>} */
  const tallies = new Map();
  let runouts = 0;
  forEachCombination(remaining, BOARD_SIZE - boardCards.length, (runout) => {
    runouts += 1;
    const hand = finalHand([...dealt, ...runout].sort(strongestFirst));
    const { made, kickers } = toExample(hand);
    let category = tallies.get(hand.name);
    if (!category) {
      category = newTally([]);
      tallies.set(hand.name, category);
    }
    const madeTally = countIn(category, made);
    countIn(madeTally, kickers);
  });

  /** @type {Partial<Record<HandName, RiverOutcome>>} */
  const hands = {};
  for (const [name, category] of tallies) {
    const made = mostFrequent(category);
    hands[name] = {
      runouts: category.runouts,
      example: [...made.cards, ...mostFrequent(made).cards],
    };
  }
  return { runouts, hands };
}

/**
 * How often a set of example cards came up, and the sets that followed it.
 * @typedef {{ runouts: number, cards: ExampleCard[], next: Map<string, Tally> }} Tally
 */

/**
 * @param {ExampleCard[]} cards
 * @returns {Tally}
 */
function newTally(cards) {
  return { runouts: 0, cards, next: new Map() };
}

/**
 * @param {Tally} tally
 * @param {ExampleCard[]} cards
 * @returns {Tally} The tally of `cards` following `tally`
 */
function countIn(tally, cards) {
  tally.runouts += 1;
  const key = exampleKey(cards);
  let next = tally.next.get(key);
  if (!next) {
    next = newTally(cards);
    tally.next.set(key, next);
  }
  return next;
}

/**
 * @param {Tally} tally
 * @returns {Tally}
 */
function mostFrequent(tally) {
  const [first, ...rest] = tally.next.values();
  let best = /** @type {Tally} */ (first);
  for (const candidate of rest) {
    if (
      candidate.runouts > best.runouts ||
      (candidate.runouts === best.runouts &&
        showsStrongerRanks(candidate.cards, best.cards))
    ) {
      best = candidate;
    }
  }
  return best;
}
