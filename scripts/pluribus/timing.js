/**
 * @typedef {import("./decisions.js").Decision} Decision
 * @typedef {import("./decisions.js").DecisionRequest} DecisionRequest
 * @typedef {import("../../src/backend/deepcfr/model.js").DecisionResponse} DecisionResponse
 * @typedef {"preflop" | "flop" | "turn" | "river"} Street
 * @typedef {Pick<DecisionResponse, "source" | "strategy"> | { source: "failed", error: string }} Outcome
 * @typedef {{ hand: number, street: Street, ms: number } & Outcome} Timing
 * @typedef {{ group: string, count: number, median: number, p95: number, p99: number, total: number }} TimingSummary
 */

/** @type {Record<number, Street>} */
const STREET_BY_BOARD_CARDS = {
  0: "preflop",
  3: "flop",
  4: "turn",
  5: "river",
};

/** @param {(request: DecisionRequest) => DecisionResponse} decide @param {DecisionRequest} request @returns {Outcome} */
function outcomeOf(decide, request) {
  try {
    const { source, strategy } = decide(request);
    return { source, strategy };
  } catch (error) {
    return { source: "failed", error: String(error) };
  }
}

/**
 * Splits off every nth hand to measure. The hands right after them warm up the
 * engine, so that no measured hand has been solved before.
 * @template Hand
 * @param {Hand[]} hands
 * @param {number} every
 * @param {number} warmUpHands
 */
export function pickHands(hands, every, warmUpHands) {
  return {
    measured: hands.filter((_, hand) => hand % every === 0),
    warmUp: hands.filter((_, hand) => hand % every === 1).slice(0, warmUpHands),
  };
}

/**
 * Times each decision, in the order it was made: the engine reuses its solves
 * of a hand's earlier streets, as it does at a table.
 * @param {Decision[][]} hands
 * @param {(request: DecisionRequest) => DecisionResponse} decide
 * @param {() => number} now in milliseconds
 * @returns {Timing[]}
 */
export function timeHands(hands, decide, now) {
  return hands.flatMap((decisions, hand) =>
    decisions.map(({ request }) => {
      const street = STREET_BY_BOARD_CARDS[request.board.length];
      const start = now();
      const outcome = outcomeOf(decide, request);
      return { hand, street, ms: now() - start, ...outcome };
    }),
  );
}

/** @param {number[]} sorted @param {number} share */
function percentile(sorted, share) {
  return sorted[Math.ceil(share * sorted.length) - 1];
}

/** @param {string} group @param {Timing[]} timings @returns {TimingSummary} */
function summarizeGroup(group, timings) {
  const sorted = timings.map(({ ms }) => ms).sort((a, b) => a - b);
  return {
    group,
    count: sorted.length,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    total: sorted.reduce((sum, ms) => sum + ms, 0),
  };
}

/** @param {Timing[]} timings */
export function summarizeTimings(timings) {
  const groups = Object.values(STREET_BY_BOARD_CARDS).flatMap((street) =>
    ["blueprint", "search", "failed"].map((source) => ({
      group: `${street} ${source}`,
      rows: timings.filter((t) => t.street === street && t.source === source),
    })),
  );
  return [...groups, { group: "all", rows: timings }]
    .filter(({ rows }) => rows.length > 0)
    .map(({ group, rows }) => summarizeGroup(group, rows));
}

/** @param {TimingSummary[]} summaries */
export function formatTimings(summaries) {
  const header = `${"decisions".padEnd(20)}${["count", "median ms", "p95 ms", "p99 ms", "total s"].map((name) => name.padStart(11)).join("")}`;
  const lines = summaries.map(({ group, count, median, p95, p99, total }) =>
    [
      group.padEnd(20),
      String(count).padStart(11),
      ...[median, p95, p99, total / 1000].map((n) => n.toFixed(1).padStart(11)),
    ].join(""),
  );
  return [header, ...lines].join("\n");
}
