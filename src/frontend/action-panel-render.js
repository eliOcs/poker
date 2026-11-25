import { html } from "lit";
import { renderBetPresets } from "./bet-presets.js";
import { snapToStep } from "../shared/snap-to-step.js";
import { formatCurrency, formatAmount } from "./currency.js";
import { renderRebuyDecision } from "./action-panel-rebuy.js";
import { ICONS } from "./icons.js";
import { formatPosition } from "./action-panel-format.js";
import { renderShowButtons } from "./action-panel-show.js";
import { renderDecisionFeedback } from "./decision-feedback.js";
import {
  renderRegisterButton,
  renderSignInButton,
} from "./registration-buttons.js";

function buildActionMap(actions) {
  const actionMap = {};
  if (actions) {
    for (const action of actions) actionMap[action.action] = action;
  }
  return actionMap;
}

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
              @click=${() => panel.sendAction({ action: "sit" })}
            >
              ${panel.buyIn ? `Sit ${formatCurrency(panel.buyIn)}` : "Sit"}
            </button>`
          : ""
      }
    </div>
  `;
}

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

function renderBuyIn(panel, action) {
  const minBB = action.min ?? 20;
  const maxBB = action.max ?? 100;
  const bigBlind = action.bigBlind ?? panel.bigBlind;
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
        @value-changed=${(e) => (panel.betAmount = e.detail.value)}
      ></phg-currency-slider>
      <div class="action-row">
        <button
          type="button"
          class="button button--secondary button--full-width"
          @click=${() =>
            panel.sendAction({
              action: "buyIn",
              amount: bbCount,
            })}
        >
          <span class="stacked"
            >Buy In ${formatAmount(stack, panel.displayBigBlind)}</span
          >
        </button>
      </div>
    </div>
  `;
}

function renderSitInLeave(panel, actionMap) {
  return html`
    <div class="action-row">
      ${
        actionMap.leave
          ? html`<button
              type="button"
              class="button button--muted button--full-width"
              @click=${() => panel.sendAction({ action: "leave" })}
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
              @click=${() => panel.sendAction({ action: "sitIn" })}
            >
              Sit In
            </button>`
          : ""
      }
    </div>
  `;
}

function renderBettingButtons(panel, actionMap, isBet, currentValue, isAllIn) {
  return html`
    ${
      actionMap.fold
        ? html`<button
            type="button"
            class="button button--danger button--full-width"
            @click=${() => panel.sendAction({ action: "fold" })}
          >
            Fold
          </button>`
        : undefined
    }
    ${
      actionMap.check
        ? html`<button
            type="button"
            class="button button--success button--full-width"
            @click=${() => panel.sendAction({ action: "check" })}
          >
            Check
          </button>`
        : undefined
    }
    ${
      actionMap.call
        ? html`<button
            type="button"
            class=${`button button--${actionMap.call.allIn ? "primary" : "success"} button--full-width`}
            @click=${() =>
              panel.sendAction({
                action: actionMap.call.allIn ? "allIn" : "call",
              })}
          >
            <span class="stacked"
              >${actionMap.call.allIn ? "All-In" : "Call"}
              ${formatAmount(actionMap.call.amount, panel.displayBigBlind)}</span
            >
          </button>`
        : undefined
    }
    <button
      type="button"
      class=${`button button--${isAllIn ? "primary" : "action"} button--full-width`}
      @click=${() =>
        panel.sendAction(
          isAllIn
            ? { action: "allIn" }
            : {
                action: isBet ? "bet" : "raise",
                amount: currentValue,
              },
        )}
    >
      <span class="stacked"
        >${isAllIn ? "All-In" : isBet ? "Bet" : "Raise to"}
        ${formatAmount(currentValue, panel.displayBigBlind)}</span
      >
    </button>
  `;
}

function renderBettingSlider(panel, actionMap, betAction) {
  const isBet = (actionMap.bet ?? undefined) !== undefined;
  const { min, max, step } = betAction;
  if (panel.betAmount < min) panel.betAmount = min;
  const currentValue = snapToStep(panel.betAmount, betAction);
  const isAllIn = currentValue >= max;

  return html`
    <div class="betting-panel">
      ${renderBetPresets(panel, betAction)}
      <phg-currency-slider
        .displayBigBlind=${panel.displayBigBlind}
        .value=${currentValue}
        .min=${min}
        .max=${max}
        .step=${step}
        @value-changed=${(e) => (panel.betAmount = e.detail.value)}
      ></phg-currency-slider>
      <div class="action-row">
        ${renderBettingButtons(panel, actionMap, isBet, currentValue, isAllIn)}
      </div>
    </div>
  `;
}

function renderSimpleActions(panel, actionMap) {
  const buttons = [];
  if (actionMap.fold) {
    buttons.push(
      html`<button
        type="button"
        class="button button--danger button--full-width"
        @click=${() => panel.sendAction({ action: "fold" })}
      >
        Fold
      </button>`,
    );
  }
  if (actionMap.check) {
    buttons.push(
      html`<button
        type="button"
        class="button button--success button--full-width"
        @click=${() => panel.sendAction({ action: "check" })}
      >
        Check
      </button>`,
    );
  }
  if (actionMap.call) {
    buttons.push(
      html`<button
        type="button"
        class=${`button button--${actionMap.call.allIn ? "primary" : "success"} button--full-width`}
        @click=${() =>
          panel.sendAction({
            action: actionMap.call.allIn ? "allIn" : "call",
          })}
      >
        <span class="stacked"
          >${actionMap.call.allIn ? "All-In" : "Call"}
          ${formatAmount(actionMap.call.amount, panel.displayBigBlind)}</span
        >
      </button>`,
    );
  }
  if (actionMap.allIn && !actionMap.call?.allIn) {
    buttons.push(
      html`<button
        type="button"
        class="button button--primary button--full-width"
        @click=${() => panel.sendAction({ action: "allIn" })}
      >
        <span class="stacked"
          >All-In
          ${formatAmount(actionMap.allIn.amount, panel.displayBigBlind)}</span
        >
      </button>`,
    );
  }
  return buttons.length > 0
    ? html`<div class="action-row game-action-row">${buttons}</div>`
    : undefined;
}

function renderCallClockButton(panel) {
  return html`<button
    type="button"
    class="button button--warning button--full-width"
    style="--button-icon-size: 24px; --button-content-gap: var(--space-md);"
    @click=${() => panel.sendAction({ action: "callClock" })}
  >
    <span class="button__icon">${ICONS.clock}</span>Call the clock
  </button>`;
}

function renderEmoteButton(panel) {
  return html`<button
    type="button"
    class="button button--secondary button--full-width"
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

function renderChatButton(panel) {
  return html`<button
    type="button"
    class="button button--secondary button--full-width"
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

function renderSocialRow(panel, actionMap) {
  const socialButtons = [];
  if (actionMap.emote) socialButtons.push(renderEmoteButton(panel));
  if (actionMap.chat) socialButtons.push(renderChatButton(panel));
  return socialButtons.length > 0
    ? html`<div class="action-row social-action-row">${socialButtons}</div>`
    : undefined;
}

function preActionToggle(panel, isActive, setAction) {
  return () =>
    panel.sendAction(isActive ? { action: "clearPreAction" } : setAction);
}

function preActionCheckbox(isChecked) {
  return html`<input
    class="pre-action-checkbox"
    type="checkbox"
    .checked=${isChecked}
    disabled
    aria-hidden="true"
  />`;
}

function renderPreActionNoBet(panel, callClock) {
  const isActive = panel.preAction?.type === "checkFold";
  return html`
    <div class="action-row game-action-row">
      <button
        type="button"
        class="button button--danger button--full-width button--pre-action"
        @click=${preActionToggle(panel, isActive, {
          action: "preAction",
          type: "checkFold",
        })}
      >
        <span class="pre-action-label"
          >${preActionCheckbox(isActive)} Check / Fold</span
        >
      </button>
      ${callClock}
    </div>
  `;
}

function renderPreActionWithBet(panel, callAmount, callClock) {
  const isFoldActive = panel.preAction?.type === "checkFold";
  const isCallActive =
    panel.preAction?.type === "callAmount" &&
    panel.preAction?.amount === callAmount;

  return html`
    <div class="action-row game-action-row">
      <button
        type="button"
        class="button button--danger button--full-width button--pre-action"
        @click=${preActionToggle(panel, isFoldActive, {
          action: "preAction",
          type: "checkFold",
        })}
      >
        <span class="pre-action-label"
          >${preActionCheckbox(isFoldActive)} Fold</span
        >
      </button>
      <button
        type="button"
        class="button button--success button--full-width button--pre-action"
        @click=${preActionToggle(panel, isCallActive, {
          action: "preAction",
          type: "callAmount",
          amount: callAmount,
        })}
      >
        <span class="pre-action-label"
          >${preActionCheckbox(isCallActive)}
          <span class="stacked"
            >Call ${formatAmount(callAmount, panel.displayBigBlind)}</span
          ></span
        >
      </button>
      ${callClock}
    </div>
  `;
}

function renderPreActionButtons(panel, preAction, callClock) {
  if (!preAction) return;
  return preAction.callAmount === 0
    ? renderPreActionNoBet(panel, callClock)
    : renderPreActionWithBet(panel, preAction.callAmount, callClock);
}

function renderWaitingActions(panel, actionMap) {
  const simple = renderSimpleActions(panel, actionMap);
  const showButtons = renderShowButtons(panel, actionMap);
  const socialRow = renderSocialRow(panel, actionMap);
  if (simple) return html`${simple}${showButtons}${socialRow}`;

  const callClock = actionMap.callClock ? renderCallClockButton(panel) : "";
  const preActions = renderPreActionButtons(
    panel,
    actionMap.preAction,
    callClock,
  );
  const callClockOnlyRow =
    !preActions && actionMap.callClock
      ? html`<div class="action-row game-action-row">
          ${renderCallClockButton(panel)}
        </div>`
      : undefined;
  return html`${preActions}${callClockOnlyRow}${showButtons}${socialRow}`;
}

function renderStart(panel, actionMap) {
  const showButtons = renderShowButtons(panel, actionMap);
  const socialRow = renderSocialRow(panel, actionMap);
  return html`
    <div class="action-row game-action-row">
      <button
        type="button"
        class="button button--primary button--full-width"
        @click=${() => panel.sendAction({ action: "start" })}
      >
        Start Game
      </button>
    </div>
    ${showButtons}${socialRow}
  `;
}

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

function renderWithoutActions(panel) {
  if (panel.seatIndex === -1 && !panel.canSit) return renderWatching(panel);
  if (panel.canSit || panel.seatedCount < 2)
    return renderWaitingForPlayers(panel);
  return html`<span class="waiting">Waiting for your turn...</span>`;
}

function renderTournamentResult(panel) {
  if (panel.isWinner) {
    return html`<span class="waiting tournament-result winner"
      >You've won!</span
    >`;
  }
  if ((panel.bustedPosition ?? undefined) !== undefined) {
    return html`<span class="waiting tournament-result"
      >You finished in ${formatPosition(panel.bustedPosition)} place</span
    >`;
  }
  return;
}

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

  if (panel.actionPending) {
    return html`<span class="waiting">Waiting for server...</span>`;
  }

  const content = panel.actions?.length
    ? renderForActionMap(panel, buildActionMap(panel.actions))
    : renderWithoutActions(panel);
  return html`${renderDecisionFeedback(panel.decisionFeedback, panel.displayBigBlind)}${content}`;
}
