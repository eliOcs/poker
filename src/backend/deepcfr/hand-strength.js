import { ALL_CARD_IDS, evaluateHand5to7 } from "./cards.js";
import { at, atI32 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {{ key: string, byPair: Int32Array, sorted: Int32Array }} BoardScores
 */

const NUM_CARDS = 52;
/** @type {BoardScores | undefined} */
let lastBoard;

/** @param {readonly CardId[]} board @returns {BoardScores} */
function scoreBoard(board) {
  const key = board.join();
  if (lastBoard?.key === key) return lastBoard;
  const live = ALL_CARD_IDS.filter((card) => !board.includes(card));
  const byPair = new Int32Array(NUM_CARDS * NUM_CARDS);
  const sorted = new Int32Array((live.length * (live.length - 1)) / 2);
  let n = 0;
  for (const [i, a] of live.entries()) {
    for (const b of live.slice(i + 1)) {
      const score = evaluateHand5to7([a, b, ...board]);
      byPair[a * NUM_CARDS + b] = byPair[b * NUM_CARDS + a] = score;
      sorted[n] = score;
      n += 1;
    }
  }
  lastBoard = { key, byPair, sorted: sorted.sort() };
  return lastBoard;
}

/** @param {Int32Array} sorted @param {number} score */
function countBelow(sorted, score) {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (atI32(sorted, mid) < score) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * Share of the opponent hands still possible that a hand beats, ties as half.
 * @param {readonly [CardId, CardId]} hole
 * @param {readonly CardId[]} board - 3 to 5 cards, none of them in `hole`
 */
export function computeHandStrengthPct(hole, board) {
  const { byPair, sorted } = scoreBoard(board);
  const [h0, h1] = hole;
  const score = atI32(byPair, h0 * NUM_CARDS + h1);
  let worse = countBelow(sorted, score);
  let notBetter = countBelow(sorted, score + 1);
  let total = sorted.length;
  for (const card of ALL_CARD_IDS) {
    if (board.includes(card) || card === h0) continue;
    for (const blocker of card === h1 ? [h0] : hole) {
      const blocked = at(byPair, blocker * NUM_CARDS + card);
      worse -= Number(blocked < score);
      notBetter -= Number(blocked <= score);
      total -= 1;
    }
  }
  return (worse + notBetter) / (2 * total);
}
