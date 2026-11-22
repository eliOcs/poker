/**
 * @typedef {0|1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16|17|18|19|20|21|22|23|24|25|26|27|28|29|30|31|32|33|34|35|36|37|38|39|40|41|42|43|44|45|46|47|48|49|50|51} CardId
 * @typedef {CardId | 52} EncodedCard
 * @typedef {[EncodedCard, EncodedCard, EncodedCard, EncodedCard, EncodedCard, EncodedCard, EncodedCard]} SevenEncodedCards
 * @typedef {0 | 1 | 2 | 3} Street
 */

const RANKS = "23456789TJQKA";
const SUITS = "cdhs";
/** @type {Map<string, number>} */
const RANK_TO_INT = new Map([...RANKS].map((ch, idx) => [ch, idx]));
/** @type {Map<string, number>} */
const SUIT_TO_INT = new Map([...SUITS].map((ch, idx) => [ch, idx]));

/** @type {readonly CardId[]} */
export const ALL_CARD_IDS = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
  22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40,
  41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51,
];

export const ABSENT_CARD = 52;
export const CAT_HIGH_CARD = 0;
export const CAT_ONE_PAIR = 1;
const CAT_TWO_PAIR = 2;
const CAT_THREE_OF_A_KIND = 3;
const CAT_STRAIGHT = 4;
const CAT_FLUSH = 5;
const CAT_FULL_HOUSE = 6;
const CAT_FOUR_OF_A_KIND = 7;
export const CAT_STRAIGHT_FLUSH = 8;

const TABLE_SIZE = 1 << RANKS.length;
const STRAIGHT_HIGH = new Int32Array(TABLE_SIZE);
const FLUSH_SCORE = new Int32Array(TABLE_SIZE);
const TOP5_PACKED = new Int32Array(TABLE_SIZE);

/**
 * @param {Int32Array} arr
 * @param {number} idx
 */
function intAt(arr, idx) {
  const value = arr[idx];
  if (value === undefined) {
    throw new RangeError(`Int32Array index ${idx} out of bounds`);
  }
  return value;
}

/** @returns {Array<{ mask: number, hi: number }>} */
function buildStraightMasks() {
  /** @type {Array<{ mask: number, hi: number }>} */
  const masks = [];
  for (let hi = 12; hi >= 4; hi -= 1) {
    let m = 0;
    for (let k = 0; k < 5; k += 1) m |= 1 << (hi - k);
    masks.push({ mask: m, hi });
  }
  masks.push({ mask: (1 << 12) | 0b1111, hi: 3 });
  return masks;
}

/**
 * @param {number} mask
 * @param {Array<{ mask: number, hi: number }>} straightMasks
 */
function findStraightHigh(mask, straightMasks) {
  for (const entry of straightMasks) {
    if ((mask & entry.mask) === entry.mask) return entry.hi;
  }
  return 0;
}

/** @param {number} mask */
function packTopFive(mask) {
  let packed = 0;
  let count = 0;
  for (let r = 12; r >= 0 && count < 5; r -= 1) {
    if ((mask >> r) & 1) {
      packed = (packed << 4) | r;
      count += 1;
    }
  }
  return count === 5 ? packed : -1;
}

(function initBitmaskTables() {
  const straightMasks = buildStraightMasks();
  for (let mask = 0; mask < TABLE_SIZE; mask += 1) {
    const sh = findStraightHigh(mask, straightMasks);
    STRAIGHT_HIGH[mask] = sh;
    const p5 = packTopFive(mask);
    if (p5 >= 0) {
      TOP5_PACKED[mask] = p5;
      FLUSH_SCORE[mask] =
        sh > 0
          ? (CAT_STRAIGHT_FLUSH << 20) | (sh << 16)
          : (CAT_FLUSH << 20) | p5;
    }
  }
})();

/**
 * @param {string} text
 * @returns {CardId}
 */
export function parseCard(text) {
  const s = text.trim();
  if (s.length !== 2) throw new Error(`Invalid card string: ${text}`);
  const r = RANK_TO_INT.get(s.charAt(0).toUpperCase());
  const su = SUIT_TO_INT.get(s.charAt(1).toLowerCase());
  if (r === undefined || su === undefined) {
    throw new Error(`Invalid card string: ${text}`);
  }
  const card = ALL_CARD_IDS[r * 4 + su];
  if (card === undefined) throw new Error(`Invalid card string: ${text}`);
  return card;
}

/**
 * @param {Int32Array} rankCounts
 * @param {number} excludeA
 * @param {number} excludeB
 */
function highestRemainingRank(rankCounts, excludeA, excludeB) {
  for (let r = 12; r >= 0; r -= 1) {
    if (r !== excludeA && r !== excludeB && intAt(rankCounts, r) > 0) return r;
  }
  return 0;
}

/** @param {Int32Array} rankCounts */
function groupRanksByCount(rankCounts) {
  /** @type {number[]} */
  const quads = [];
  /** @type {number[]} */
  const trips = [];
  /** @type {number[]} */
  const pairs = [];
  /** @type {number[]} */
  const singles = [];
  for (let r = 12; r >= 0; r -= 1) {
    const cnt = intAt(rankCounts, r);
    if (cnt === 4) quads.push(r);
    else if (cnt === 3) trips.push(r);
    else if (cnt === 2) pairs.push(r);
    else if (cnt === 1) singles.push(r);
  }
  return { quads, trips, pairs, singles };
}

/** @param {readonly CardId[]} cards */
function collectCardMasks(cards) {
  const suitMasks = new Int32Array(4);
  const rankCounts = new Int32Array(13);
  for (const card of cards) {
    const r = card >> 2;
    const su = card & 3;
    suitMasks[su] = intAt(suitMasks, su) | (1 << r);
    rankCounts[r] = intAt(rankCounts, r) + 1;
  }
  let flushBest = 0;
  let allMask = 0;
  for (let su = 0; su < 4; su += 1) {
    const mask = intAt(suitMasks, su);
    allMask |= mask;
    flushBest = Math.max(flushBest, intAt(FLUSH_SCORE, mask));
  }
  return { rankCounts, allMask, flushBest };
}

/**
 * @param {number[]} pairs
 * @param {number[]} singles
 * @param {Int32Array} rankCounts
 */
function scorePairCategories(pairs, singles, rankCounts) {
  let score = 0;
  const p0 = pairs[0];
  if (p0 !== undefined) {
    const s0 = singles[0] ?? 0;
    const s1 = singles[1] ?? 0;
    const s2 = singles[2] ?? 0;
    score =
      (CAT_ONE_PAIR << 20) | (p0 << 16) | (s0 << 12) | (s1 << 8) | (s2 << 4);
  }
  const p1 = pairs[1];
  if (p0 !== undefined && p1 !== undefined) {
    const k1 = highestRemainingRank(rankCounts, p0, p1);
    score = Math.max(
      score,
      (CAT_TWO_PAIR << 20) | (p0 << 16) | (p1 << 12) | (k1 << 8),
    );
  }
  return score;
}

/**
 * @param {number[]} quads
 * @param {number[]} trips
 * @param {number[]} pairs
 * @param {number[]} singles
 * @param {Int32Array} rankCounts
 */
function scoreHighCategories(quads, trips, pairs, singles, rankCounts) {
  let score = 0;
  const t0 = trips[0];
  if (t0 !== undefined) {
    const k1 = singles[0] ?? 0;
    const k2 = singles[1] ?? 0;
    score = (CAT_THREE_OF_A_KIND << 20) | (t0 << 16) | (k1 << 12) | (k2 << 8);
    const fullHousePair = Math.max(trips[1] ?? -1, pairs[0] ?? -1);
    if (fullHousePair >= 0) {
      score = Math.max(
        score,
        (CAT_FULL_HOUSE << 20) | (t0 << 16) | (fullHousePair << 12),
      );
    }
  }
  const q0 = quads[0];
  if (q0 !== undefined) {
    const k1 = highestRemainingRank(rankCounts, q0, -1);
    score = Math.max(
      score,
      (CAT_FOUR_OF_A_KIND << 20) | (q0 << 16) | (k1 << 12),
    );
  }
  return score;
}

/**
 * @param {readonly CardId[]} cards
 * @returns {number}
 */
export function evaluateHand5to7(cards) {
  if (cards.length < 5 || cards.length > 7) {
    throw new Error(`Need 5..7 cards, got ${cards.length}`);
  }
  const { rankCounts, allMask, flushBest } = collectCardMasks(cards);
  const { quads, trips, pairs, singles } = groupRanksByCount(rankCounts);
  const st = intAt(STRAIGHT_HIGH, allMask);
  const straightScore = st > 0 ? (CAT_STRAIGHT << 20) | (st << 16) : 0;

  return Math.max(
    (CAT_HIGH_CARD << 20) | intAt(TOP5_PACKED, allMask),
    scorePairCategories(pairs, singles, rankCounts),
    scoreHighCategories(quads, trips, pairs, singles, rankCounts),
    straightScore,
    flushBest,
  );
}

/**
 * @param {readonly [CardId, CardId]} hole
 * @param {readonly [CardId, CardId, CardId, CardId, CardId]} board
 * @param {Street} street
 * @returns {SevenEncodedCards}
 */
function placeVisibleCards(hole, board, street) {
  const hiHole = hole[0] >= hole[1] ? hole[0] : hole[1];
  const loHole = hole[0] >= hole[1] ? hole[1] : hole[0];
  /** @type {SevenEncodedCards} */
  const out = [
    hiHole,
    loHole,
    ABSENT_CARD,
    ABSENT_CARD,
    ABSENT_CARD,
    ABSENT_CARD,
    ABSENT_CARD,
  ];
  if (street >= 1) {
    /** @type {[CardId, CardId, CardId]} */
    const flop = [board[0], board[1], board[2]];
    flop.sort((a, b) => b - a);
    out[2] = flop[0];
    out[3] = flop[1];
    out[4] = flop[2];
  }
  if (street >= 2) out[5] = board[3];
  if (street >= 3) out[6] = board[4];
  return out;
}

/**
 * @param {EncodedCard} cid
 * @param {Int32Array} suitMap
 * @param {{ nextSuit: number }} state
 * @returns {EncodedCard}
 */
function relabelCardSuit(cid, suitMap, state) {
  if (cid === ABSENT_CARD) return ABSENT_CARD;
  const suit = cid & 3;
  let mapped = intAt(suitMap, suit);
  if (mapped < 0) {
    mapped = state.nextSuit;
    suitMap[suit] = mapped;
    state.nextSuit += 1;
  }
  const remapped = ALL_CARD_IDS[(cid & ~3) | mapped];
  if (remapped === undefined) {
    throw new RangeError(`Mapped card out of range: ${cid}`);
  }
  return remapped;
}

/**
 * @param {readonly [CardId, CardId]} hole
 * @param {readonly [CardId, CardId, CardId, CardId, CardId]} board
 * @param {Street} street
 * @returns {SevenEncodedCards}
 */
export function canonicalizeCards(hole, board, street) {
  const cards = placeVisibleCards(hole, board, street);
  const suitMap = new Int32Array(4).fill(-1);
  const state = { nextSuit: 0 };
  return [
    relabelCardSuit(cards[0], suitMap, state),
    relabelCardSuit(cards[1], suitMap, state),
    relabelCardSuit(cards[2], suitMap, state),
    relabelCardSuit(cards[3], suitMap, state),
    relabelCardSuit(cards[4], suitMap, state),
    relabelCardSuit(cards[5], suitMap, state),
    relabelCardSuit(cards[6], suitMap, state),
  ];
}
