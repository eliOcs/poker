import { html } from "lit";
import { ICONS } from "./icons.js";
import { formatAmount } from "./currency.js";

/**
 * @typedef {import('../backend/decision-feedback.js').DecisionFeedback} DecisionFeedback
 * @typedef {import('../backend/decision-feedback.js').FeedbackChoice} FeedbackChoice
 * @typedef {import('../backend/poker/types.js').Cents} Cents
 */

const GRADES = {
  optimal: { label: "Optimal", icon: ICONS.check },
  close: { label: "Close", icon: ICONS.minus },
  suboptimal: { label: "Not optimal", icon: ICONS.close },
};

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

/**
 * @param {DecisionFeedback|undefined} feedback
 * @param {Cents} displayBigBlind
 */
export function renderDecisionFeedback(feedback, displayBigBlind) {
  if (!feedback) return "";
  const grade = GRADES[feedback.grade];
  return html`<div class="decision-feedback" role="status">
    <span class=${`decision-grade decision-grade--${feedback.grade}`}
      >${grade.icon} ${grade.label}</span
    >
    <span class="decision-strategy">
      <span>Solver:</span>
      ${feedback.strategy.map(
        (choice, index) =>
          html`<span
            class=${
              index === feedback.chosen
                ? "decision-choice decision-choice--chosen"
                : "decision-choice"
            }
            >${choiceLabel(choice, displayBigBlind)}
            ${Math.round(choice.frequency * 100)}%</span
          >`,
      )}
    </span>
  </div>`;
}
