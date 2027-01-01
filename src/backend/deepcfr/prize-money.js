import { at } from "./at.js";
import { perSeat, seatsOf } from "./state.js";

/**
 * @typedef {import("../poker/types.js").Cents} Cents
 * @typedef {import("./state.js").PerSeat<Cents>} Stacks
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {object} Tournament
 * @property {number[]} prizes - What each place wins, starting with first
 * @property {Cents[]} others - Stacks at the other tables
 * @typedef {object} PrizePressure - Log prize value per chip, zero at face value
 * @property {number} loss - For the chips a player loses by busting
 * @property {number} gain - For the chips a player wins by doubling up
 * @typedef {object} Stakes - What the players compete for
 * @property {import("./state.js").PerSeat<PrizePressure>} pressure
 * @property {Tournament | undefined} tournament - Undefined in a cash game
 */

const NODES = 64;
const EARLIEST = 1e-5;
const LATEST = 30;
/** Within about 10% of face value, playing for chips is playing for prizes. */
const FACE_VALUE_TOLERANCE = 0.1;

/** @param {readonly number[]} values */
function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * Expected prize of the first player under the Independent Chip Model. Its
 * finishing order is the order in which exponential clocks ring whose rates
 * are the stacks, so the expectation is one integral over the time the
 * player's own clock rings.
 * @param {Cents} stack
 * @param {readonly Cents[]} rivals
 * @param {readonly number[]} prizes
 */
function icmEquity(stack, rivals, prizes) {
  const start = Math.log(EARLIEST / (stack + sum(rivals)));
  const step = (Math.log(LATEST) - start) / (NODES - 1);
  let equity = -at(prizes, 0) * Math.expm1(-stack * Math.exp(start));
  for (let node = 0; node < NODES; node += 1) {
    const time = Math.exp(start + node * step);
    const weight = node === 0 || node === NODES - 1 ? step / 2 : step;
    const density = stack * time * Math.exp(-stack * time);
    equity += weight * density * expectedPrize(rivals, prizes, time);
  }
  return equity;
}

/**
 * @param {readonly Cents[]} rivals
 * @param {readonly number[]} prizes
 * @param {number} time
 */
function expectedPrize(rivals, prizes, time) {
  const ahead = prizes.map((_, place) => Number(place === 0));
  for (const rival of rivals) {
    const finishesAhead = -Math.expm1(-rival * time);
    for (let place = ahead.length - 1; place >= 0; place -= 1) {
      const oneFewer = place === 0 ? 0 : at(ahead, place - 1);
      ahead[place] =
        at(ahead, place) + finishesAhead * (oneFewer - at(ahead, place));
    }
  }
  return sum(ahead.map((chance, place) => chance * at(prizes, place)));
}

/** What is left to play for, beyond what the next player out wins. @param {number[]} prizes @param {number} players */
function openPrizes(prizes, players) {
  const guaranteed = prizes[players - 1] ?? 0;
  return prizes.slice(0, players).map((prize) => prize - guaranteed);
}

/**
 * What a player has after a hand, in chips that are each worth an average share
 * of the open prizes.
 * @param {Stacks} before
 * @param {Cents[]} after - Stacks of the same seats
 * @param {SeatIndex} seat
 * @param {Tournament} tournament
 */
export function prizeChips(before, after, seat, { prizes, others }) {
  const isIn = (/** @type {Cents} */ stack) => stack > 0;
  const open = openPrizes(prizes, before.filter(isIn).length + others.length);
  const chipsPerPrize = (sum(before) + sum(others)) / sum(open);
  const stack = at(after, seat);
  const rivals = [...after.filter((_, other) => other !== seat), ...others];
  const left = rivals.filter(isIn);
  return stack > 0
    ? icmEquity(stack, left, open) * chipsPerPrize
    : (open[left.length] ?? 0) * chipsPerPrize;
}

/**
 * @param {Stacks} stacks
 * @param {Tournament | undefined} tournament - Undefined in a cash game
 * @returns {import("./state.js").PerSeat<PrizePressure>}
 */
export function prizePressure(stacks, tournament) {
  const table = { numSeats: stacks.length };
  if (!tournament) return perSeat(table, () => ({ loss: 0, gain: 0 }));
  const { others } = tournament;
  const players = stacks.filter((stack) => stack > 0).length + others.length;
  const open = openPrizes(tournament.prizes, players);
  const tableChips = sum(stacks);
  const chipsPerPrize = (tableChips + sum(others)) / sum(open);

  return perSeat(table, (seat) => {
    const stack = stacks[seat];
    if (stack === 0) return { loss: 0, gain: 0 };
    const rivals = seatsOf(table)
      .filter((other) => other !== seat && stacks[other] > 0)
      .map((other) => stacks[other]);
    const tablemates = tableChips - stack;
    const won = Math.min(stack, tablemates / 2);
    const shorter = rivals.map((rival) => rival * (1 - won / tablemates));
    const before =
      icmEquity(stack, [...rivals, ...others], open) * chipsPerPrize;
    const after =
      icmEquity(stack + won, [...shorter, ...others], open) * chipsPerPrize;
    return {
      loss: Math.log(before / stack),
      gain: Math.log((after - before) / won),
    };
  });
}

/** @param {Stakes} stakes */
export function chipsKeepFaceValue({ pressure }) {
  return pressure.every(
    ({ loss, gain }) =>
      Math.max(Math.abs(loss), Math.abs(gain)) < FACE_VALUE_TOLERANCE,
  );
}
