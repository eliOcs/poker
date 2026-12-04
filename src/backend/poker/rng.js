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

/**
 * A table's starting random state: `RNG_SEED` when set, so tests replay the
 * same deals, otherwise none, so it draws from `Math.random`.
 * @returns {number | undefined}
 */
export function initialRandomState() {
  const value = process.env.RNG_SEED;
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new Error(`RNG_SEED must be a whole number, got ${value}`);
  }
  return Number(value);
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
