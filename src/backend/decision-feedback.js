/**
 * @typedef {import('./poker/types.js').Cents} Cents
 * @typedef {import('./bot-engine.js').EngineAction} EngineAction
 * @typedef {import('./bot-engine.js').EngineChoice} EngineChoice
 * @typedef {"optimal"|"close"|"suboptimal"} DecisionGrade
 * @typedef {{ action: "fold"|"check"|"call" } | { action: "bet"|"raise", to: Cents }} FeedbackAction
 * @typedef {FeedbackAction & { frequency: number }} FeedbackChoice
 *
 * @typedef {object} DecisionFeedback
 * @property {DecisionGrade} grade
 * @property {FeedbackChoice[]} strategy - Up to the three most probable engine choices, plus the learner's choice if outside them
 * @property {number} chosen - Index in `strategy` of the learner's action
 *
 * @typedef {"unopened"|"matched"|"facingBet"} DecisionSpot - Whether anyone has bet this street, and whether the learner owes chips to it
 */

/** Teaching tolerances, not claims about how much EV an action gives up. */
const CORRECT_FREQUENCY = 0.25;
const CLOSE_FREQUENCY = 0.05;
const SAME_SIZE_RATIO = 1.25;
const MAX_SHOWN_PLAYS = 3;

/**
 * @param {DecisionSpot} spot
 * @returns {"bet"|"raise"}
 */
export function wagerName(spot) {
  return spot === "unopened" ? "bet" : "raise";
}

/**
 * @param {EngineAction} action
 * @param {DecisionSpot} spot
 * @returns {FeedbackAction}
 */
function describe(action, spot) {
  if (action.type === "fold") return { action: "fold" };
  if (action.type === "call") {
    return { action: spot === "facingBet" ? "call" : "check" };
  }
  return { action: wagerName(spot), to: action.to };
}

/**
 * @param {EngineChoice[]} strategy
 * @param {EngineAction} action
 * @returns {number} the engine choice the action stands for, or -1
 */
function findChoice(strategy, action) {
  if (action.type !== "raise") {
    return strategy.findIndex((choice) => choice.type === action.type);
  }
  let best = -1;
  let bestRatio = SAME_SIZE_RATIO;
  strategy.forEach((choice, index) => {
    if (choice.type !== "raise") return;
    const ratio =
      Math.max(choice.to, action.to) / Math.min(choice.to, action.to);
    if (ratio <= bestRatio) {
      best = index;
      bestRatio = ratio;
    }
  });
  return best;
}

/**
 * @param {EngineChoice[]} strategy
 * @param {number} limit
 * @returns {Set<number>}
 */
function topChoiceIndices(strategy, limit) {
  return new Set(
    strategy
      .map((choice, index) => ({ p: choice.p, index }))
      .filter(({ p }) => p > 0)
      .sort((a, b) => b.p - a.p || a.index - b.index)
      .slice(0, limit)
      .map(({ index }) => index),
  );
}

/**
 * @param {EngineChoice[]} strategy
 * @param {EngineAction} action
 * @param {DecisionSpot} spot
 * @returns {DecisionFeedback}
 */
export function gradeDecision(strategy, action, spot) {
  const total = strategy.reduce((sum, choice) => sum + choice.p, 0);
  const typeFrequency =
    strategy
      .filter((choice) => choice.type === action.type)
      .reduce((sum, choice) => sum + choice.p, 0) / total;
  const index = findChoice(strategy, action);
  const chosenFrequency = (strategy[index]?.p ?? 0) / total;

  /** @type {DecisionGrade} */
  let grade = "optimal";
  if (typeFrequency < CLOSE_FREQUENCY) grade = "suboptimal";
  else if (
    typeFrequency < CORRECT_FREQUENCY ||
    chosenFrequency < CLOSE_FREQUENCY
  ) {
    grade = "close";
  }

  const topIndices = topChoiceIndices(strategy, MAX_SHOWN_PLAYS);

  /** @type {{ choice: FeedbackChoice, isChosen: boolean }[]} */
  const shown = strategy.flatMap((choice, i) =>
    topIndices.has(i) || i === index
      ? [
          {
            choice: { ...describe(choice, spot), frequency: choice.p / total },
            isChosen: i === index,
          },
        ]
      : [],
  );
  if (index === -1) {
    shown.push({
      choice: { ...describe(action, spot), frequency: 0 },
      isChosen: true,
    });
  }
  return {
    grade,
    strategy: shown.map(({ choice }) => choice),
    chosen: shown.findIndex(({ isChosen }) => isChosen),
  };
}
