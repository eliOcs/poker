import { describe, it } from "node:test";
import assert from "node:assert";
import { parseTimerSpeed } from "../../../src/backend/poker/game-constants.js";

describe("timer speed", () => {
  it("runs clocks in real time unless told otherwise", () => {
    assert.equal(parseTimerSpeed(undefined), 1);
  });

  it("runs clocks the given number of times faster", () => {
    assert.equal(parseTimerSpeed("10"), 10);
  });

  it("refuses a speed that is not a positive whole number", () => {
    for (const value of ["", "0", "-2", "1.5", "1e4", "fast"]) {
      assert.throws(
        () => parseTimerSpeed(value),
        /TIMER_SPEED must be a positive integer/,
      );
    }
  });
});
