import * as logger from "../logger.js";

/**
 * @param {number} state
 * @returns {number} in [0, 1)
 */
function mulberry32Output(state) {
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * @param {number} seed
 * @returns {() => number} in [0, 1)
 */
export function mulberry32(seed) {
  let state = seed;
  return () => mulberry32Output((state += 0x6d2b79f5));
}

const seed = parseInt(process.env.RNG_SEED ?? "", 10);
if (!isNaN(seed)) logger.debug("using seeded PRNG", { seed });

/** @returns {number | undefined} */
export function initialRandomState() {
  return isNaN(seed) ? undefined : seed;
}

/**
 * @param {{ randomState?: number }} owner
 * @returns {number} in [0, 1)
 */
export function nextRandom(owner) {
  if (owner.randomState === undefined) return Math.random();
  owner.randomState += 0x6d2b79f5;
  return mulberry32Output(owner.randomState);
}
