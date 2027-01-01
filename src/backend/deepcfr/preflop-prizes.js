import { prizeChips } from "./prize-money.js";
import { at } from "./at.js";

/**
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {(winner: 0 | 1, c0: number, c1: number) => readonly [number, number]} Prizes - What both players win, in BB of average worth, when one of them takes the pot after putting in these BB
 */

/**
 * What each player still bets after the flop, in pots: ten cases about as
 * likely as each other in our own tournament hands.
 */
const LATER_BETS = [0, 0, 0, 0, 0.2, 0.4, 0.8, 1.4, 2.5, 6];

/**
 * @param {NLHEState} state
 * @param {readonly [SeatIndex, SeatIndex]} players - Left in the hand
 * @param {import("./prize-money.js").Tournament} tournament
 * @returns {Prizes}
 */
export function prizesBetween(state, players, tournament) {
  const { initialStacks, totalBets, bigBlind } = state;
  const worth = (
    /** @type {number[]} */ after,
    /** @type {SeatIndex} */ seat,
  ) => prizeChips(initialStacks, after, seat, tournament) / bigBlind;
  const [before0, before1] = [
    worth(initialStacks, players[0]),
    worth(initialStacks, players[1]),
  ];
  /** @type {Map<string, readonly [number, number]>} */
  const known = new Map();

  return (winner, c0, c1) => {
    const key = `${winner}|${c0}|${c1}`;
    const priced = known.get(key);
    if (priced) return priced;
    /** @type {number[]} */
    const paid = [...totalBets];
    paid[players[0]] = Math.round(c0 * bigBlind);
    paid[players[1]] = Math.round(c1 * bigBlind);
    const pot = paid.reduce((sum, bet) => sum + bet, 0);
    const after = initialStacks.map(
      (stack, seat) =>
        stack - at(paid, seat) + (seat === players[winner] ? pot : 0),
    );
    const won = /** @type {const} */ ([
      worth(after, players[0]) - before0,
      worth(after, players[1]) - before1,
    ]);
    known.set(key, won);
    return won;
  };
}

/**
 * What a share of the chips in the middle on the flop is worth to a player,
 * counting what both still bet: a chip lost later costs more than one won.
 * @param {Prizes} prizes
 * @param {0 | 1} player
 * @param {{ paid: number, pot: number, behind: number }} flop - In BB
 */
export function priceFlop(prizes, player, { paid, pot, behind }) {
  const price = { win: 0, lose: 0, pot };
  for (const pots of LATER_BETS) {
    const later = Math.min(pots * pot, behind);
    const final = paid + later;
    price.win += prizes(player, final, final)[player] / LATER_BETS.length;
    price.lose +=
      prizes(player === 0 ? 1 : 0, final, final)[player] / LATER_BETS.length;
    price.pot += (2 * later) / LATER_BETS.length;
  }
  return price;
}
