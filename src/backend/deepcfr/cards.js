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

const SCRATCH_SUIT_MASKS = new Int32Array(4);
const SCRATCH_RANK_COUNTS = new Int32Array(13);
const SCRATCH_USED = new Uint8Array(52);
const SCRATCH_REM = new Int32Array(52);
const SCRATCH_GROUPS = new Int32Array(8);

/**
 * @param {Int32Array} suitMasks
 */
function flushAndAllMask(suitMasks) {
  const s0 = intAt(suitMasks, 0);
  const s1 = intAt(suitMasks, 1);
  const s2 = intAt(suitMasks, 2);
  const s3 = intAt(suitMasks, 3);
  const fl = Math.max(
    intAt(FLUSH_SCORE, s0),
    intAt(FLUSH_SCORE, s1),
    intAt(FLUSH_SCORE, s2),
    intAt(FLUSH_SCORE, s3),
  );
  return { fl, allMask: s0 | s1 | s2 | s3 };
}

/**
 * @param {Int32Array} groups
 * @param {number} start
 * @param {number} end
 * @param {number} rank
 */
function putFirstEmptyGroupSlot(groups, start, end, rank) {
  for (let i = start; i < end; i += 1) {
    if (intAt(groups, i) < 0) {
      groups[i] = rank;
      return;
    }
  }
}

/**
 * @param {Int32Array} rankCounts
 * @param {Int32Array} groups
 */
function fillRankGroups(rankCounts, groups) {
  groups.fill(-1);
  for (let r = 12; r >= 0; r -= 1) {
    const cnt = intAt(rankCounts, r);
    if (cnt === 1) putFirstEmptyGroupSlot(groups, 5, 8, r);
    else if (cnt === 2) putFirstEmptyGroupSlot(groups, 3, 5, r);
    else if (cnt === 3) putFirstEmptyGroupSlot(groups, 1, 3, r);
    else if (cnt === 4) putFirstEmptyGroupSlot(groups, 0, 1, r);
  }
}

/**
 * @param {number} mask
 */
function highestBitRank(mask) {
  for (let r = 12; r >= 0; r -= 1) {
    if (((mask >> r) & 1) !== 0) return r;
  }
  return 0;
}

/**
 * @param {number} allMask
 * @param {Int32Array} groups
 */
function scorePairAndTripsFromGroups(allMask, groups) {
  let score = (CAT_HIGH_CARD << 20) | intAt(TOP5_PACKED, allMask);
  const pair1 = intAt(groups, 3);
  const pair2 = intAt(groups, 4);
  const trip1 = intAt(groups, 1);
  const s1 = Math.max(intAt(groups, 5), 0);
  const s2 = Math.max(intAt(groups, 6), 0);
  const s3 = Math.max(intAt(groups, 7), 0);

  if (pair1 >= 0) {
    score = Math.max(
      score,
      (CAT_ONE_PAIR << 20) | (pair1 << 16) | (s1 << 12) | (s2 << 8) | (s3 << 4),
    );
  }
  if (pair2 >= 0) {
    const k1 = highestBitRank(allMask & ~((1 << pair1) | (1 << pair2)));
    score = Math.max(
      score,
      (CAT_TWO_PAIR << 20) | (pair1 << 16) | (pair2 << 12) | (k1 << 8),
    );
  }
  if (trip1 >= 0) {
    score = Math.max(
      score,
      (CAT_THREE_OF_A_KIND << 20) | (trip1 << 16) | (s1 << 12) | (s2 << 8),
    );
  }
  return score;
}

/**
 * @param {Int32Array} suitMasks
 * @param {Int32Array} rankCounts
 */
function evalFromScratchMasks(suitMasks, rankCounts) {
  const { fl, allMask } = flushAndAllMask(suitMasks);
  fillRankGroups(rankCounts, SCRATCH_GROUPS);
  let score = scorePairAndTripsFromGroups(allMask, SCRATCH_GROUPS);

  const st = intAt(STRAIGHT_HIGH, allMask);
  if (st > 0) score = Math.max(score, (CAT_STRAIGHT << 20) | (st << 16));
  if (fl > score) score = fl;

  const trip1 = intAt(SCRATCH_GROUPS, 1);
  const fhPair = Math.max(intAt(SCRATCH_GROUPS, 2), intAt(SCRATCH_GROUPS, 3));
  if (trip1 >= 0 && fhPair >= 0) {
    score = Math.max(
      score,
      (CAT_FULL_HOUSE << 20) | (trip1 << 16) | (fhPair << 12),
    );
  }
  const quadR = intAt(SCRATCH_GROUPS, 0);
  if (quadR >= 0) {
    const k1 = highestBitRank(allMask & ~(1 << quadR));
    score = Math.max(
      score,
      (CAT_FOUR_OF_A_KIND << 20) | (quadR << 16) | (k1 << 12),
    );
  }
  return fl > score ? fl : score;
}

/**
 * @param {readonly CardId[]} cards
 * @returns {number}
 */
export function evaluateHand5to7(cards) {
  if (cards.length < 5 || cards.length > 7) {
    throw new Error(`Need 5..7 cards, got ${cards.length}`);
  }
  SCRATCH_SUIT_MASKS.fill(0);
  SCRATCH_RANK_COUNTS.fill(0);
  for (const card of cards) {
    const r = card >> 2;
    const su = card & 3;
    SCRATCH_SUIT_MASKS[su] = intAt(SCRATCH_SUIT_MASKS, su) | (1 << r);
    SCRATCH_RANK_COUNTS[r] = intAt(SCRATCH_RANK_COUNTS, r) + 1;
  }
  return evalFromScratchMasks(SCRATCH_SUIT_MASKS, SCRATCH_RANK_COUNTS);
}

/**
 * @param {readonly [CardId, CardId]} hole
 * @param {readonly CardId[]} visBoard
 */
function initHandStrengthScratch(hole, visBoard) {
  SCRATCH_SUIT_MASKS.fill(0);
  SCRATCH_RANK_COUNTS.fill(0);
  SCRATCH_USED.fill(0);
  SCRATCH_USED[hole[0]] = 1;
  SCRATCH_USED[hole[1]] = 1;
  for (const card of visBoard) {
    SCRATCH_USED[card] = 1;
    const su = card & 3;
    const r = card >> 2;
    SCRATCH_SUIT_MASKS[su] = intAt(SCRATCH_SUIT_MASKS, su) | (1 << r);
    SCRATCH_RANK_COUNTS[r] = intAt(SCRATCH_RANK_COUNTS, r) + 1;
  }
  let nRem = 0;
  for (let c = 0; c < 52; c += 1) {
    if (SCRATCH_USED[c] === 0) {
      SCRATCH_REM[nRem] = c;
      nRem += 1;
    }
  }
  return nRem;
}

/**
 * @param {readonly [CardId, CardId]} hole
 * @param {readonly CardId[]} visBoard
 * @param {number} heroScore
 * @returns {number}
 */
export function computeHandStrengthPct(hole, visBoard, heroScore) {
  if (visBoard.length < 3 || visBoard.length > 5) {
    throw new Error(
      `Expected 3, 4, or 5 visible board cards, got ${visBoard.length}`,
    );
  }
  const nRem = initHandStrengthScratch(hole, visBoard);
  let wins = 0;
  let ties = 0;
  let total = 0;
  for (let i = 0; i < nRem; i += 1) {
    const a = intAt(SCRATCH_REM, i);
    const ra = a >> 2;
    const sa = a & 3;
    const prevSa = intAt(SCRATCH_SUIT_MASKS, sa);
    SCRATCH_SUIT_MASKS[sa] = prevSa | (1 << ra);
    SCRATCH_RANK_COUNTS[ra] = intAt(SCRATCH_RANK_COUNTS, ra) + 1;
    for (let j = i + 1; j < nRem; j += 1) {
      const b = intAt(SCRATCH_REM, j);
      const rb = b >> 2;
      const sb = b & 3;
      const prevSb = intAt(SCRATCH_SUIT_MASKS, sb);
      SCRATCH_SUIT_MASKS[sb] = prevSb | (1 << rb);
      SCRATCH_RANK_COUNTS[rb] = intAt(SCRATCH_RANK_COUNTS, rb) + 1;
      const opp = evalFromScratchMasks(SCRATCH_SUIT_MASKS, SCRATCH_RANK_COUNTS);
      if (heroScore > opp) wins += 1;
      else if (heroScore === opp) ties += 1;
      total += 1;
      SCRATCH_SUIT_MASKS[sb] = prevSb;
      SCRATCH_RANK_COUNTS[rb] = intAt(SCRATCH_RANK_COUNTS, rb) - 1;
    }
    SCRATCH_SUIT_MASKS[sa] = prevSa;
    SCRATCH_RANK_COUNTS[ra] = intAt(SCRATCH_RANK_COUNTS, ra) - 1;
  }
  return (wins + 0.5 * ties) / total;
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
