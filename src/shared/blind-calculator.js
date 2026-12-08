/**
 * Generates gradual tournament blind structures from the expected chip pool.
 *
 * The model follows common PokerChipForum guidance for home tournaments:
 * blind growth is geometric, so percentage increases stay broadly consistent,
 * and the finish is estimated when about 20 big blinds remain in play.
 *
 * @typedef {number} Cents
 */

const RUNOUT_LEVELS = 3;
const BIG_BLINDS_IN_PLAY_AT_FINISH = 20;

/**
 * Conventional blind values within each power of ten. Quarter values keep
 * slower structures gradual while the wider upper steps avoid awkward blinds.
 */
const NICE_MANTISSAS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8, 10];

/**
 * @typedef {object} BlindStructureOptions
 * @property {number} playerCount
 * @property {Cents} startingStack - Also the stack each rebuy brings
 * @property {number} expectedRebuys
 * @property {Cents} startingSmallBlind - Every blind is a multiple of it
 * @property {number} targetAverageGrowth - Desired average increase per level (for example 0.4 for 40%)
 */

/**
 * @typedef {object} CalculatedBlindLevel
 * @property {number} level
 * @property {Cents} small
 * @property {Cents} big
 */

/**
 * @typedef {object} BlindStructure
 * @property {number} targetLevel - First level whose big blind reaches the finish estimate
 * @property {CalculatedBlindLevel[]} levels
 */

/**
 * @param {string} name
 * @param {number} value
 */
function requirePositiveSafeInteger(name, value) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

/**
 * Produces playable candidates near an unrounded amount.
 * @param {Cents} amount
 * @param {Cents} smallestChip
 * @returns {Cents[]}
 */
function blindCandidates(amount, smallestChip) {
  const minimumExponent = Math.floor(Math.log10(smallestChip)) - 1;
  const maximumExponent = Math.floor(Math.log10(amount)) + 1;
  const candidates = new Set([smallestChip]);

  for (
    let exponent = minimumExponent;
    exponent <= maximumExponent;
    exponent += 1
  ) {
    const scale = 10 ** exponent;
    for (const mantissa of NICE_MANTISSAS) {
      const candidate =
        Math.round((mantissa * scale) / smallestChip) * smallestChip;
      if (candidate >= smallestChip && Number.isSafeInteger(candidate)) {
        candidates.add(candidate);
      }
    }
  }

  return [...candidates].sort((left, right) => left - right);
}

/**
 * Rounds to the closest conventional blind value. Logarithmic distance makes
 * rounding symmetric by percentage rather than by absolute chip difference.
 * @param {number} amount
 * @param {Cents} smallestChip
 * @param {Cents} [greaterThan]
 * @returns {Cents}
 */
function roundBlind(amount, smallestChip, greaterThan = 0) {
  const candidateRange = Math.max(amount, greaterThan + smallestChip);
  const candidates = blindCandidates(candidateRange, smallestChip).filter(
    (candidate) => candidate > greaterThan,
  );

  const closest = candidates.reduce((best, candidate) => {
    const distance = Math.abs(Math.log(candidate / amount));
    const bestDistance = Math.abs(Math.log(best / amount));
    return distance < bestDistance ? candidate : best;
  });

  return closest;
}

/**
 * @param {BlindStructureOptions} options
 * @returns {Cents}
 */
function calculateTotalChips({ playerCount, startingStack, expectedRebuys }) {
  requirePositiveSafeInteger("playerCount", playerCount);
  requirePositiveSafeInteger("startingStack", startingStack);
  const totalChips = (playerCount + expectedRebuys) * startingStack;
  requirePositiveSafeInteger("totalChips", totalChips);
  return totalChips;
}

/**
 * @param {number} index
 * @param {Cents} previousSmall
 * @param {BlindStructureOptions} options
 * @returns {CalculatedBlindLevel}
 */
function calculateLevel(
  index,
  previousSmall,
  { startingSmallBlind, targetAverageGrowth },
) {
  const rawSmall = startingSmallBlind * (1 + targetAverageGrowth) ** index;
  const small =
    index === 0
      ? startingSmallBlind
      : roundBlind(rawSmall, startingSmallBlind, previousSmall);

  const big = small * 2;
  requirePositiveSafeInteger("big blind", big);

  return { level: index + 1, small, big };
}

/**
 * Builds a structure whose unrounded blinds grow by the requested percentage,
 * stopping at the first conventionally rounded level that reaches the
 * 20-big-blind finish estimate, plus the runout levels.
 * @param {BlindStructureOptions} options
 * @returns {BlindStructure}
 */
export function calculateBlindStructure(options) {
  const targetBigBlind =
    calculateTotalChips(options) / BIG_BLINDS_IN_PLAY_AT_FINISH;
  /** @type {CalculatedBlindLevel[]} */
  const levels = [];
  let targetLevel;

  while (
    targetLevel === undefined ||
    levels.length < targetLevel + RUNOUT_LEVELS
  ) {
    const index = levels.length;
    const previousSmall = levels[index - 1]?.small ?? 0;
    const level = calculateLevel(index, previousSmall, options);
    levels.push(level);

    if (targetLevel === undefined && index > 0 && level.big >= targetBigBlind) {
      targetLevel = level.level;
    }
  }
  return { targetLevel, levels };
}
