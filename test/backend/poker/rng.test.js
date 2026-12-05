import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mulberry32, nextRandom } from "../../../src/backend/poker/rng.js";

/** @param {string | undefined} seed */
async function loadWithSeed(seed) {
  if (seed === undefined) delete process.env.RNG_SEED;
  else process.env.RNG_SEED = seed;
  const url = new URL("../../../src/backend/poker/rng.js", import.meta.url);
  // Node caches ES modules by URL, so a new query loads the module again.
  url.searchParams.set("seed", String(seed));
  return import(url.href);
}

describe("rng", () => {
  const runSeed = process.env.RNG_SEED;

  afterEach(() => {
    if (runSeed === undefined) delete process.env.RNG_SEED;
    else process.env.RNG_SEED = runSeed;
  });

  it("leaves a table unseeded without RNG_SEED, so it draws from Math.random", async () => {
    const rng = await loadWithSeed(undefined);

    assert.equal(rng.initialRandomState(), undefined);
  });

  it("starts every table from RNG_SEED, so tests replay the same deals", async () => {
    const rng = await loadWithSeed("12345");

    assert.equal(rng.initialRandomState(), 12345);
  });

  it("refuses to load with an RNG_SEED that is not a whole number", async () => {
    for (const value of ["1e4", "-3", "seed"]) {
      await assert.rejects(
        loadWithSeed(value),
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
