/**
 * Shared tournament clock logic for blind level progression and breaks.
 * Used by both sit-n-go (tournament-tick.js) and MTT (mtt.js).
 */

/**
 * @typedef {object} ClockState
 * @property {number} level
 * @property {number} levelTicks
 * @property {BreakPhase} breakPhase
 * @property {import('../../shared/tournament.js').BlindLevel[]} blindLevels
 * @property {number} levelDurationTicks
 * @property {number[]} breakAfterLevels
 * @property {number} breakDurationTicks
 */

/**
 * @typedef {{ kind: "none" }
 *   | { kind: "pending" }
 *   | { kind: "on", elapsedTicks: number }} BreakPhase
 */

/** @param {{ breakPhase: BreakPhase }} clock */
export function isOnBreak({ breakPhase }) {
  return breakPhase.kind === "on";
}

/** @param {{ breakPhase: BreakPhase }} clock */
export function startBreak(clock) {
  clock.breakPhase = { kind: "on", elapsedTicks: 0 };
}

/**
 * @param {{ breakPhase: BreakPhase, breakDurationTicks: number, levelDurationTicks: number, levelTicks: number }} clock
 */
export function ticksToNextLevel(clock) {
  const { breakPhase } = clock;
  return breakPhase.kind === "on"
    ? clock.breakDurationTicks - breakPhase.elapsedTicks
    : clock.levelDurationTicks - clock.levelTicks;
}

/**
 * @typedef {object} ClockTickResult
 * @property {boolean} levelChanged
 * @property {boolean} breakStarted
 * @property {boolean} breakEnded
 * @property {number|undefined} completedLevel
 */

/**
 * @returns {ClockTickResult}
 */
function emptyResult() {
  return {
    levelChanged: false,
    breakStarted: false,
    breakEnded: false,
    completedLevel: undefined,
  };
}

/**
 * @param {ClockState} clock
 */
function advanceLevel(clock) {
  if (clock.level < clock.blindLevels.length) {
    clock.level += 1;
  }
}

/**
 * @param {ClockState} clock
 * @param {{ kind: "on", elapsedTicks: number }} breakPhase
 * @returns {ClockTickResult}
 */
function tickBreak(clock, breakPhase) {
  const result = emptyResult();
  breakPhase.elapsedTicks += 1;
  if (breakPhase.elapsedTicks >= clock.breakDurationTicks) {
    clock.breakPhase = { kind: "none" };
    advanceLevel(clock);
    result.breakEnded = true;
    result.levelChanged = true;
  }
  return result;
}

/**
 * @param {ClockState} clock
 * @param {boolean} canStartBreak - Whether a break can start now (e.g. all tables waiting)
 * @returns {ClockTickResult}
 */
function tickLevel(clock, canStartBreak) {
  const result = emptyResult();

  if (clock.breakPhase.kind === "pending") {
    if (canStartBreak) {
      startBreak(clock);
      result.breakStarted = true;
    }
    return result;
  }

  clock.levelTicks += 1;

  if (clock.levelTicks < clock.levelDurationTicks) {
    return result;
  }

  clock.levelTicks = 0;
  result.completedLevel = clock.level;

  if (!clock.breakAfterLevels.includes(clock.level)) {
    advanceLevel(clock);
    result.levelChanged = true;
    return result;
  }

  if (canStartBreak) {
    startBreak(clock);
    result.breakStarted = true;
  } else {
    clock.breakPhase = { kind: "pending" };
  }

  return result;
}

/**
 * Advance the tournament clock by one tick.
 * @param {ClockState} clock - Mutable clock state
 * @param {boolean} canStartBreak - Whether a break can begin right now
 * @returns {ClockTickResult}
 */
export function tickClock(clock, canStartBreak) {
  if (clock.breakPhase.kind === "on") {
    return tickBreak(clock, clock.breakPhase);
  }
  return tickLevel(clock, canStartBreak);
}
