/**
 * @typedef {import("../../src/backend/deepcfr/state.js").NLHEState} NLHEState
 * @typedef {import("../../src/backend/deepcfr/model.js").StrategyChoice} StrategyChoice
 * @typedef {import("./decisions.js").Action["type"]} ActionType
 * @typedef {{ spot: string, theirs: ActionType, ours: StrategyChoice[] }} Comparison
 * @typedef {{ spot: string, count: number, theirs: Record<ActionType, number>, ours: Record<ActionType, number>, agreement: number }} SpotSummary
 */

const STREETS = ["preflop", "flop", "turn", "river"];
/** @type {ActionType[]} */
const ACTION_TYPES = ["fold", "call", "raise"];

/** @param {NLHEState} state @param {number} seat */
function preflopSpot(state, seat) {
  if (state.raisesThisStreet > 1) return "vs re-raise";
  if (state.raisesThisStreet === 1) {
    return seat === state.bbSeat ? "big blind vs raise" : "vs raise";
  }
  if (state.hasPreflopCall) return "vs limp";
  return seat === state.sbSeat ? "small blind first in" : "first in";
}

/** @param {NLHEState} state @param {number} seat */
function postflopSpot(state, seat) {
  if (state.currentBet > 0) return "vs bet";
  const { aggressors } = state;
  const role =
    aggressors.kind !== "none" && aggressors.last === seat
      ? "raiser"
      : "caller";
  const isFirst = state.history.at(-1)?.street !== state.street;
  return `${role} ${isFirst ? "first" : "checked to"}`;
}

/**
 * Names the situation of the player to act, coarsely enough to count.
 * @param {NLHEState} state
 * @param {number} seat
 */
export function spotOf(state, seat) {
  const situation =
    state.street === 0 ? preflopSpot(state, seat) : postflopSpot(state, seat);
  return `${STREETS[state.street]} ${situation}`;
}

/** @param {(type: ActionType) => number} share */
function shares(share) {
  return { fold: share("fold"), call: share("call"), raise: share("raise") };
}

/** @param {StrategyChoice[]} strategy @param {ActionType} type */
function chanceOf(strategy, type) {
  return strategy.reduce((sum, c) => sum + (c.type === type ? c.p : 0), 0);
}

/** @param {number[]} values */
function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** @param {string} spot @param {Comparison[]} rows @returns {SpotSummary} */
function summarizeSpot(spot, rows) {
  return {
    spot,
    count: rows.length,
    theirs: shares((type) => mean(rows.map((r) => Number(r.theirs === type)))),
    ours: shares((type) => mean(rows.map((r) => chanceOf(r.ours, type)))),
    agreement: mean(rows.map((r) => chanceOf(r.ours, r.theirs))),
  };
}

/**
 * Compares how often each side folds, calls (or checks) and raises (or bets)
 * on the same decisions. Agreement is the chance that we act as they did.
 * @param {Comparison[]} comparisons
 */
export function summarize(comparisons) {
  const bySpot = Object.groupBy(comparisons, ({ spot }) => spot);
  return [
    ...Object.entries(bySpot)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([spot, rows = []]) => summarizeSpot(spot, rows)),
    summarizeSpot("all", comparisons),
  ];
}

/** @param {number} share */
function percent(share) {
  return (100 * share).toFixed(1).padStart(6);
}

/** @param {SpotSummary[]} summaries */
export function formatSummaries(summaries) {
  const header = `${"% of decisions".padEnd(28)}${"count".padStart(6)}     ${"they fold/call/raise".padEnd(20)}     ${"we fold/call/raise".padEnd(20)}     agree`;
  const lines = summaries.map(({ spot, count, theirs, ours, agreement }) =>
    [
      spot.padEnd(28) + String(count).padStart(6),
      ACTION_TYPES.map((type) => percent(theirs[type])).join(" "),
      ACTION_TYPES.map((type) => percent(ours[type])).join(" "),
      percent(agreement),
    ].join("     "),
  );
  return [header, ...lines].join("\n");
}
