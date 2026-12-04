import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  initialRandomState,
  mulberry32,
  nextRandom,
} from "../../../src/backend/poker/rng.js";

describe("rng", () => {
  const runSeed = process.env.RNG_SEED;

  afterEach(() => {
    if (runSeed === undefined) delete process.env.RNG_SEED;
    else process.env.RNG_SEED = runSeed;
  });

  it("leaves a table unseeded without RNG_SEED, so it draws from Math.random", () => {
    delete process.env.RNG_SEED;
    assert.equal(initialRandomState(), undefined);
  });

  it("starts every table from RNG_SEED, so tests replay the same deals", () => {
    process.env.RNG_SEED = "12345";
    assert.equal(initialRandomState(), 12345);
  });

  it("refuses an RNG_SEED that is not a whole number", () => {
    for (const value of ["1e4", "-3", "seed"]) {
      process.env.RNG_SEED = value;
      assert.throws(
        () => initialRandomState(),
        /RNG_SEED must be a whole number/,
      );
    }
  });

  it("replays the same draws from the same state", () => {
    const table = { randomState: 7 };
    const replay = mulberry32(7);

    const draws = [nextRandom(table), nextRandom(table), nextRandom(table)];

    assert.deepEqual(draws, [replay(), replay(), replay()]);
    assert.ok(draws.every((draw) => draw >= 0 && draw < 1));
  });
});
