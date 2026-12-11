import { html } from "lit";
import { renderBetPresets } from "./bet-presets.js";
import { snapToStep } from "../shared/snap-to-step.js";
import { formatAmount } from "./currency.js";
import { formatCurrency } from "../shared/currency.js";
import { renderRebuyDecision } from "./action-panel-rebuy.js";
import { ICONS } from "./icons.js";
import { formatPosition } from "./seat-utils.js";
import { renderShowButtons } from "./action-panel-show.js";
import {
  renderFixedActions,
  renderPreActionButtons,
  renderWagerButtons,
} from "./action-panel-betting.js";
import { renderWaitingFeedback } from "./decision-feedback.js";
import {
  renderRegisterButton,
  renderSignInButton,
} from "./registration-buttons.js";

/**
 * @typedef {import('./action-panel.js').ActionPanel} ActionPanel
 * @typedef {import('./action-panel-betting.js').ActionMap} ActionMap
 * @typedef {import('../backend/poker/player-view.js').PlayerAction} PlayerAction
 * @typedef {import('../backend/poker/types.js').Cents} Cents
 */

/**
 * @param {PlayerAction[]} actions
 * @returns {ActionMap}
 */
function buildActionMap(actions) {
  return /** @type {ActionMap} */ (
    Object.fromEntries(actions.map((action) => [action.action, action]))
  );
}

/** @param {ActionPanel} panel */
function renderWaitingForPlayers(panel) {
  return html`
    <div class="waiting-panel">
      ${
        panel.seatedCount < 2
          ? html`<span class="waiting">Waiting for players...</span>`
          : ""
      }
      ${
        panel.canSit
          ? html`<button
              type="button"
              class="button button--primary"
              data-intent="sit"
              @click=${() => {
                panel.sendAction({ action: "sit" });
              }}
            >
              ${panel.buyIn ? `Sit ${formatCurrency(panel.buyIn)}` : "Sit"}
            </button>`
          : ""
      }
    </div>
  `;
}

/** @param {ActionPanel} panel */
function renderWatching(panel) {
  return html`
    <div class="waiting-panel">
      <span class="waiting"
        >${panel.isGuest ? "Watching as a guest" : "Watching"}</span
      >
      ${
        panel.registerLabel
          ? renderRegisterButton({
              label: panel.registerLabel,
              disabled: false,
              onRegister: () => {
                panel.dispatchEvent(
                  new CustomEvent("register-tournament", { bubbles: true }),
                );
              },
            })
          : ""
      }
      ${
        panel.isGuest
          ? renderSignInButton({
              requiresRegistration: panel.requiresRegistration,
              registrationOpen: !!panel.registerLabel,
              onSignIn: () => {
                panel.dispatchEvent(
                  new CustomEvent("open-sign-in", { bubbles: true }),
                );
              },
            })
          : ""
      }
    </div>
  `;
}

/**
 * @param {ActionPanel} panel
 * @param {import('../backend/poker/player-view.js').ActionBuyIn} action
 */
function renderBuyIn(panel, action) {
  const { min: minBB, max: maxBB, bigBlind } = action;
  const minStack = minBB * bigBlind;
  const maxStack = maxBB * bigBlind;
  const defaultStack = Math.min(80, maxBB) * bigBlind;
  const stack =
    panel.betAmount >= minStack && panel.betAmount <= maxStack
      ? panel.betAmount
      : defaultStack;
  const bbCount = Math.round(stack / bigBlind);

  return html`
    <div class="betting-panel">
      <phg-currency-slider
        .displayBigBlind=${panel.displayBigBlind}
        .value=${stack}
        .min=${minStack}
        .max=${maxStack}
        .step=${panel.chipDenomination * 10}
        @value-changed=${(/** @type {CustomEvent<{ value: Cents }>} */ e) => {
          panel.betAmount = e.detail.value;
        }}
      ></phg-currency-slider>
      <div class="action-row">
        <button
          type="button"
          class="button button--secondary button--full-width"
          data-intent="buyIn"
          @click=${() => {
            panel.sendAction({
              action: "buyIn",
              amount: bbCount,
            });
          }}
        >
          <span class="stacked"
            >Buy In ${formatAmount(stack, panel.displayBigBlind)}</span
          >
        </button>
      </div>
    </div>
  `;
}

/**
 * @param {ActionPanel} panel
 * @param {ActionMap} actionMap
 */
function renderSitInLeave(panel, actionMap) {
  return html`
    <div class="action-row">
      ${
        actionMap.leave
          ? html`<button
              type="button"
              class="button button--muted button--full-width"
              data-intent="leave"
              @click=${() => {
                panel.sendAction({ action: "leave" });
              }}
            >
              Leave Table
            </button>`
          : ""
      }
      ${
        actionMap.sitIn
          ? html`<button
              type="button"
              class="button button--success button--full-width"
              data-intent="sitIn"
              @click=${() => {
                panel.sendAction({ action: "sitIn" });
              }}
            >
              Sit In
            </button>`
          : ""
      }
    </div>
  `;
}

/**
 * @param {ActionPanel} panel
 * @param {ActionMap} actionMap
 * @param {import('../backend/poker/player-view.js').ActionBet | import('../backend/poker/player-view.js').ActionRaise} betAction
 */
function renderBettingSlider(panel, actionMap, betAction) {
  const { min, max, step } = betAction;
  if (panel.betAmount < min) panel.betAmount = min;
  const currentValue = snapToStep(panel.betAmount, betAction);
  const isAllIn = currentValue >= max;

  return html`
    <div class="betting-panel">
      ${renderBetPresets(panel, betAction, (value) => {
        panel.betAmount = value;
      })}
      <phg-currency-slider
        .displayBigBlind=${panel.displayBigBlind}
        .value=${currentValue}
        .min=${min}
        .max=${max}
        .step=${step}
        @value-changed=${(/** @type {CustomEvent<{ value: Cents }>} */ e) => {
          panel.betAmount = e.detail.value;
        }}
      ></phg-currency-slider>
      ${renderWagerButtons(panel, actionMap, {
        action: betAction.action,
        amount: currentValue,
        isAllIn,
      })}
    </div>
  `;
}

/** @param {ActionPanel} panel */
function renderCallClockButton(panel) {
  return html`<button
    type="button"
    class="button button--warning button--full-width"
    style="--button-icon-size: 24px; --button-content-gap: var(--space-md);"
    data-intent="callClock"
    @click=${() => {
      panel.sendAction({ action: "callClock" });
    }}
  >
    <span class="button__icon">${ICONS.clock}</span>Call the clock
  </button>`;
}

/** @param {ActionPanel} panel */
function renderEmoteButton(panel) {
  return html`<button
    type="button"
    class="button button--secondary button--full-width"
    data-intent="emote"
    @click=${() =>
      panel.dispatchEvent(
        new CustomEvent("open-emote-picker", {
          bubbles: true,
        }),
      )}
  >
    Emote
  </button>`;
}

/** @param {ActionPanel} panel */
function renderChatButton(panel) {
  return html`<button
    type="button"
    class="button button--secondary button--full-width"
    data-intent="chat"
    @click=${() =>
      panel.dispatchEvent(
        new CustomEvent("open-chat", {
          bubbles: true,
        }),
      )}
  >
    Chat
  </button>`;
}

/**
 * @param {ActionPanel} panel
 * @param {ActionMap} actionMap
 */
function renderSocialRow(panel, actionMap) {
  const socialButtons = [];
  if (actionMap.emote) socialButtons.push(renderEmoteButton(panel));
  if (actionMap.chat) socialButtons.push(renderChatButton(panel));
  return socialButtons.length > 0
    ? html`<div class="action-row social-action-row">${socialButtons}</div>`
    : undefined;
}

/**
 * @param {ActionPanel} panel
 * @param {ActionMap} actionMap
 */
function renderWaitingActions(panel, actionMap) {
  const callClock = actionMap.callClock
    ? html`<div class="action-row game-action-row">
        ${renderCallClockButton(panel)}
      </div>`
    : undefined;
  const decisions =
    renderFixedActions(panel, actionMap) ??
    renderPreActionButtons(panel, actionMap.preAction);
  return html`${renderSocialRow(panel, actionMap)}${callClock}${renderShowButtons(
    panel,
    actionMap,
  )}${decisions}`;
}

/**
 * @param {ActionPanel} panel
 * @param {ActionMap} actionMap
 */
function renderStart(panel, actionMap) {
  const showButtons = renderShowButtons(panel, actionMap);
  const socialRow = renderSocialRow(panel, actionMap);
  return html`
    ${socialRow}${showButtons}
    <div class="action-row game-action-row">
      <button
        type="button"
        class="button button--primary button--full-width"
        data-intent="start"
        @click=${() => {
          panel.sendAction({ action: "start" });
        }}
      >
        Start Game
      </button>
    </div>
  `;
}

/**
 * @param {ActionPanel} panel
 * @param {ActionMap} actionMap
 */
function renderForActionMap(panel, actionMap) {
  if (actionMap.buyIn) return renderBuyIn(panel, actionMap.buyIn);
  if (actionMap.rebuy) return renderRebuyDecision(panel);
  if (actionMap.sitIn || actionMap.leave)
    return renderSitInLeave(panel, actionMap);
  if (actionMap.start) return renderStart(panel, actionMap);
  const betAction = actionMap.bet ?? actionMap.raise;
  if (betAction) return renderBettingSlider(panel, actionMap, betAction);
  return renderWaitingActions(panel, actionMap);
}

/** @param {ActionPanel} panel */
function renderWithoutActions(panel) {
  if (panel.seatIndex === undefined && !panel.canSit)
    return renderWatching(panel);
  if (panel.canSit || panel.seatedCount < 2)
    return renderWaitingForPlayers(panel);
  return html`<span class="waiting">Waiting for your turn...</span>`;
}

/** @param {ActionPanel} panel */
function renderTournamentResult(panel) {
  if (panel.isWinner) {
    return html`<span class="waiting tournament-result winner"
      >You've won!</span
    >`;
  }
  if (panel.bustedPosition !== undefined) {
    return html`<span class="waiting tournament-result"
      >You finished in ${formatPosition(panel.bustedPosition)} place</span
    >`;
  }
  return;
}

/** @param {ActionPanel} panel */
export function renderActionPanel(panel) {
  const tournamentResult = renderTournamentResult(panel);
  if (tournamentResult) return tournamentResult;

  if (panel.connectionStatus !== "connected") {
    return html`<span class="waiting"
      >${
        panel.connectionStatus === "connecting"
          ? "Reconnecting..."
          : "Disconnected"
      }</span
    >`;
  }

  const feedback = renderWaitingFeedback(panel);
  if (!panel.actions.length) return feedback || renderWithoutActions(panel);
  return html`${feedback}${renderForActionMap(panel, buildActionMap(panel.actions))}`;
}
