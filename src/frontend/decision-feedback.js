import { html } from "lit";
import { formatAmount } from "./currency.js";
import { renderGrade, renderStrategyChart } from "./strategy-chart.js";
import { fractionToPercentage } from "../shared/percentage.js";

/**
 * @typedef {import('../backend/decision-feedback.js').DecisionFeedback} DecisionFeedback
 * @typedef {import('../backend/decision-feedback.js').FeedbackChoice} FeedbackChoice
 * @typedef {import('../backend/poker/types.js').Cents} Cents
 * @typedef {import('../backend/poker/player-view.js').PlayerAction} PlayerAction
 * @typedef {import('./strategy-chart.js').Legend} Legend
 */

/**
 * @param {FeedbackChoice} choice
 * @param {Cents} displayBigBlind
 * @returns {string}
 */
function choiceLabel(choice, displayBigBlind) {
  switch (choice.action) {
    case "fold":
      return "Fold";
    case "check":
      return "Check";
    case "call":
      return "Call";
    case "bet":
      return `Bet ${formatAmount(choice.to, displayBigBlind)}`;
    case "raise":
      return `Raise to ${formatAmount(choice.to, displayBigBlind)}`;
  }
}

/** @type {ReadonlySet<PlayerAction["action"]>} */
const BETTING_ACTIONS = new Set([
  "fold",
  "check",
  "call",
  "bet",
  "raise",
  "allIn",
]);

/**
 * @param {{ actions?: PlayerAction[], decisionFeedback?: DecisionFeedback, displayBigBlind: Cents }} panel
 */
export function renderWaitingFeedback(panel) {
  if (panel.actions?.some(({ action }) => BETTING_ACTIONS.has(action))) {
    return "";
  }
  return renderDecisionFeedback(panel.decisionFeedback, panel.displayBigBlind);
}

/** @type {Record<FeedbackChoice["action"], Legend>} */
const LEGENDS = {
  fold: "fold",
  check: "call",
  call: "call",
  bet: "raise",
  raise: "raise",
};

/**
 * @param {DecisionFeedback|undefined} feedback
 * @param {Cents} displayBigBlind
 */
function renderDecisionFeedback(feedback, displayBigBlind) {
  if (!feedback) return "";
  const rows = feedback.strategy.map((choice, index) => ({
    label: choiceLabel(choice, displayBigBlind),
    frequency: fractionToPercentage(choice.frequency),
    legend: LEGENDS[choice.action],
    chosen: index === feedback.chosen,
  }));
  return html`<div class="decision-feedback" role="status">
    ${renderGrade(feedback.grade)} ${renderStrategyChart("Solver", rows)}
  </div>`;
}
