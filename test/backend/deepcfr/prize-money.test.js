import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  prizeChips,
  prizePressure,
} from "../../../src/backend/deepcfr/prize-money.js";

/** @param {number} actual @param {number} expected @param {number} within */
function assertNear(actual, expected, within) {
  assert.ok(Math.abs(actual - expected) < within, `${actual} vs ${expected}`);
}

/** @param {number[]} stacks @param {number[]} prizes @param {number[]} [others] */
function pressureAt(stacks, prizes, others = []) {
  return prizePressure(/** @type {any} */ (stacks), { prizes, others });
}

describe("bot engine prize pressure", () => {
  it("leaves chips at face value when only the winner is paid", () => {
    for (const seat of pressureAt([500, 1500, 0, 4000, 0, 0], [1])) {
      assertNear(seat.loss, 0, 1e-4);
      assertNear(seat.gain, 0, 1e-4);
    }
  });

  it("leaves chips at face value heads-up, where second place is safe", () => {
    const [short, big] = pressureAt([1000, 3000, 0, 0, 0, 0], [0.7, 0.2, 0.1]);

    assertNear(short.loss, 0, 1e-4);
    assertNear(big.gain, 0, 1e-4);
  });

  it("values the equal stacks of a bubble as finishing orders do", () => {
    const [first] = pressureAt([1000, 1000, 1000, 1000], [0.5, 0.3, 0.2]);
    // Malmuth-Harville by hand for 2000 chips against three stacks of 2000 / 3.
    const [win, rivalWins] = [1 / 2, 1 / 6];
    const second = 3 * rivalWins * (3 / 5);
    const third = 6 * rivalWins * (1 / 5) * (3 / 4);
    const doubled = win * 0.5 + second * 0.3 + third * 0.2;

    assertNear(first.loss, 0, 1e-4);
    assertNear(first.gain, Math.log((doubled - 0.25) * 4), 1e-4);
  });

  it("pays a player who busts for the place it takes", () => {
    const stacks = /** @type {any} */ ([1000, 1000, 1000, 1000, 0, 0]);
    const tournament = { prizes: [0.5, 0.3, 0.2, 0.1], others: [] };
    const worth = (/** @type {number[]} */ after) =>
      prizeChips(stacks, after, 0, tournament);

    // 4000 chips play for the 0.7 that the prizes pay beyond the last one.
    assertNear(worth([0, 2000, 1000, 1000, 0, 0]), 0, 1e-9);
    assertNear(worth([0, 3000, 0, 1000, 0, 0]), (0.1 / 0.7) * 4000, 1e-6);
    assertNear(worth([4000, 0, 0, 0, 0, 0]), (0.4 / 0.7) * 4000, 0.1);
  });

  it("discounts won chips more on the bubble than early in a tournament", () => {
    const prizes = [0.5, 0.3, 0.2];
    const [alone] = pressureAt([1000, 1000, 1000, 1000], prizes);
    const [early] = pressureAt(
      [1000, 1000, 1000, 1000],
      prizes,
      Array.from({ length: 60 }, () => 1000),
    );

    assert.ok(alone.gain < early.gain && early.gain < 0);
  });
});
