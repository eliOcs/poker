import { html } from "lit";
import { formatAmount } from "./currency.js";

/**
 * @typedef {import('../backend/poker/types.js').Cents} Cents
 * @typedef {import('../backend/poker/player-view.js').PlayerAction} PlayerAction
 * @typedef {import('../backend/poker/player-view.js').ActionPreAction} ActionPreAction
 * @typedef {import('../backend/poker/pre-action.js').PreAction} PreAction
 * @typedef {{ [K in PlayerAction["action"]]?: Extract<PlayerAction, { action: K }> }} ActionMap
 * @typedef {object} BettingPanel
 * @property {Cents} displayBigBlind
 * @property {PreAction} [preAction]
 * @property {(intent: BettingIntent) => void} sendAction
 * @typedef {{ action: "fold" | "check" | "call" | "allIn" | "clearPreAction" }
 *   | { action: "bet" | "raise", amount: Cents }
 *   | ({ action: "preAction" } & PreAction)} BettingIntent
 */

/** @type {Record<"bet" | "raise", string>} */
const WAGER_LABELS = { bet: "Bet", raise: "Raise to" };

/** @param {[unknown, unknown, unknown]} slots */
function renderBettingRow(slots) {
  return html`<div class="action-row game-action-row betting-row">
    ${slots.map(
      (slot) =>
        slot ?? html`<span class="betting-slot" aria-hidden="true"></span>`,
    )}
  </div>`;
}

/** @param {BettingPanel} panel @param {ActionMap} actionMap */
function renderFoldButton(panel, actionMap) {
  if (!actionMap.fold) return;
  return html`<button
    type="button"
    class="button button--danger button--full-width"
    data-intent="fold"
    @click=${() => {
      panel.sendAction({ action: "fold" });
    }}
  >
    <span class="stacked">Fold</span>
  </button>`;
}

/** @param {BettingPanel} panel @param {ActionMap} actionMap */
function renderCheckOrCallButton(panel, actionMap) {
  if (actionMap.check) {
    return html`<button
      type="button"
      class="button button--success button--full-width"
      data-intent="check"
      @click=${() => {
        panel.sendAction({ action: "check" });
      }}
    >
      <span class="stacked">Check</span>
    </button>`;
  }
  const call = actionMap.call;
  if (!call) return;
  return html`<button
    type="button"
    class=${`button button--${call.allIn ? "primary" : "success"} button--full-width`}
    data-intent=${`call:${call.amount}`}
    @click=${() => {
      panel.sendAction({ action: call.allIn ? "allIn" : "call" });
    }}
  >
    <span class="stacked"
      >${call.allIn ? "All-In" : "Call"}
      ${formatAmount(call.amount, panel.displayBigBlind)}</span
    >
  </button>`;
}

/**
 * @param {BettingPanel} panel
 * @param {ActionMap} actionMap
 * @param {{ action: "bet" | "raise", amount: Cents, isAllIn: boolean, suggested: boolean }} wager
 */
export function renderWagerButtons(
  panel,
  actionMap,
  { action, amount, isAllIn, suggested },
) {
  return renderBettingRow([
    renderFoldButton(panel, actionMap),
    renderCheckOrCallButton(panel, actionMap),
    html`<button
      type="button"
      class=${`button button--${isAllIn ? "primary" : "action"} button--full-width`}
      data-intent=${action}
      ?data-suggested=${suggested}
      @click=${() => {
        panel.sendAction(isAllIn ? { action: "allIn" } : { action, amount });
      }}
    >
      <span class="stacked"
        >${isAllIn ? "All-In" : WAGER_LABELS[action]}
        ${formatAmount(amount, panel.displayBigBlind)}</span
      >
    </button>`,
  ]);
}

/** @param {BettingPanel} panel @param {ActionMap} actionMap */
function renderStandaloneAllIn(panel, actionMap) {
  const allIn = actionMap.allIn;
  if (!allIn || actionMap.call?.allIn) return;
  return html`<button
    type="button"
    class="button button--primary button--full-width"
    data-intent=${`allIn:${allIn.amount}`}
    @click=${() => {
      panel.sendAction({ action: "allIn" });
    }}
  >
    <span class="stacked"
      >All-In ${formatAmount(allIn.amount, panel.displayBigBlind)}</span
    >
  </button>`;
}

/** @param {BettingPanel} panel @param {ActionMap} actionMap */
export function renderFixedActions(panel, actionMap) {
  /** @type {[unknown, unknown, unknown]} */
  const slots = [
    renderFoldButton(panel, actionMap),
    renderCheckOrCallButton(panel, actionMap),
    renderStandaloneAllIn(panel, actionMap),
  ];
  return slots.some(Boolean) ? renderBettingRow(slots) : undefined;
}

/** @param {boolean} isChecked */
function preActionCheckbox(isChecked) {
  return html`<input
    class="pre-action-checkbox"
    type="checkbox"
    .checked=${isChecked}
    disabled
    aria-hidden="true"
  />`;
}

/** @param {PreAction} preAction */
function preActionIntent(preAction) {
  return preAction.type === "checkFold" ? "fold" : `call:${preAction.amount}`;
}

/**
 * @param {PreAction | undefined} active
 * @param {PreAction} preAction
 */
function isActivePreAction(active, preAction) {
  return (
    active !== undefined &&
    preActionIntent(active) === preActionIntent(preAction)
  );
}

/**
 * @param {BettingPanel} panel
 * @param {{ label: string, variant: "danger" | "success", preAction: PreAction }} choice
 */
function renderPreActionButton(panel, { label, variant, preAction }) {
  const isActive = isActivePreAction(panel.preAction, preAction);
  return html`<button
    type="button"
    class="button button--${variant} button--full-width button--pre-action"
    data-intent=${preActionIntent(preAction)}
    @click=${() => {
      panel.sendAction(
        isActive
          ? { action: "clearPreAction" }
          : { action: "preAction", ...preAction },
      );
    }}
  >
    <span class="pre-action-label"
      >${preActionCheckbox(isActive)}
      <span class="stacked">${label}</span></span
    >
  </button>`;
}

/**
 * @param {BettingPanel} panel
 * @param {ActionPreAction | undefined} preAction
 */
export function renderPreActionButtons(panel, preAction) {
  if (!preAction) return;
  const { callAmount } = preAction;
  const fold = renderPreActionButton(panel, {
    label: callAmount === 0 ? "Check / Fold" : "Fold",
    variant: "danger",
    preAction: { type: "checkFold" },
  });
  const call =
    callAmount === 0
      ? undefined
      : renderPreActionButton(panel, {
          label: `Call ${formatAmount(callAmount, panel.displayBigBlind)}`,
          variant: "success",
          preAction: { type: "callAmount", amount: callAmount },
        });
  return renderBettingRow([fold, call, undefined]);
}
