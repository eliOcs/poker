import { describe, it } from "node:test";
import assert from "node:assert";
import { calculateBlindStructure } from "../../../src/shared/blind-calculator.js";

const BASE_OPTIONS = {
  playerCount: 8,
  startingStack: 500_000,
  expectedRebuys: 4,
  startingSmallBlind: 2500,
  targetAverageGrowth: 0.4,
};

describe("blind-calculator", () => {
  it("grows conventional blinds until 20 big blinds remain, then runs out three levels", () => {
    const structure = calculateBlindStructure(BASE_OPTIONS);

    assert.equal(structure.targetLevel, 13);
    assert.deepEqual(structure.levels[0], { level: 1, small: 2500, big: 5000 });
    assert.deepEqual(
      structure.levels.map(({ small }) => small),
      [
        2500, 5000, 7500, 10_000, 12_500, 15_000, 20_000, 25_000, 40_000,
        50_000, 80_000, 100_000, 150_000, 200_000, 300_000, 400_000,
      ],
    );
    assert.equal(structure.levels[12].big, 300_000);
  });

  it("counts each expected rebuy as one more starting stack in play", () => {
    const withRebuys = calculateBlindStructure(BASE_OPTIONS);

    assert.deepEqual(
      calculateBlindStructure({
        ...BASE_OPTIONS,
        playerCount: 12,
        expectedRebuys: 0,
      }),
      withRebuys,
    );
    assert.equal(
      calculateBlindStructure({ ...BASE_OPTIONS, expectedRebuys: 0 })
        .targetLevel,
      12,
    );
  });

  it("keeps every blind a multiple of the starting small blind", () => {
    const structure = calculateBlindStructure({
      ...BASE_OPTIONS,
      startingSmallBlind: 15,
    });

    for (const { small, big } of structure.levels) {
      assert.equal(small % 15, 0);
      assert.equal(big % 15, 0);
    }
  });

  it("rejects inputs that cannot produce a valid structure", () => {
    assert.throws(
      () => calculateBlindStructure({ ...BASE_OPTIONS, playerCount: 0 }),
      /playerCount must be a positive safe integer/,
    );
    assert.throws(
      () =>
        calculateBlindStructure({
          ...BASE_OPTIONS,
          startingStack: 5001,
          expectedRebuys: 0.5,
        }),
      /totalChips must be a positive safe integer/,
    );
  });
});
