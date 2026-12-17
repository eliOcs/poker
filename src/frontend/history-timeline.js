import { html } from "lit";
import { formatCurrency } from "../shared/currency.js";
import {
  getReplayEntryStatus,
  getReplayStepIndexForAction,
  getReplayStepIndexForStreet,
} from "./history-replay.js";

/**
 * @typedef {import('../backend/poker/hand-history/view.js').HandPot} HandPot
 */

/**
 * After the main pot, a pot without a winning hand only gave back a bet
 * nobody called.
 * @param {HandPot} pot
 * @param {number} index
 */
function isReturnedBet(pot, index) {
  return index > 0 && !pot.winning_hand;
}

/**
 * @param {number} index
 * @param {number} count - Pots contested in the hand
 */
function potLabel(index, count) {
  if (count === 1) return "";
  if (index === 0) return "Main pot";
  return count === 2 ? "Side pot" : `Side pot ${index}`;
}

/** @param {import('../backend/poker/deck.js').Card[] | null | undefined} cards */
function renderShowdownCards(cards) {
  if (!cards?.length) return "";
  return html`<div class="showdown-cards">
    ${cards.map(
      (card) =>
        html`<phg-card .card=${card} noAnimation size="medium"></phg-card>`,
    )}
  </div>`;
}

/**
 * @param {import('./history.js').LoadedHistory} history
 * @param {HandPot["player_wins"][number]} win
 */
function renderWin(history, win) {
  const isYou = win.player_id === history.playerId;
  return html`
    <div class="showdown-winner ${isYou ? "you" : ""}">
      <span class="winner-name">${history.getPlayerName(win.player_id)}</span>
      won
      <span class="winner-amount">${formatCurrency(win.win_amount)}</span>
    </div>
  `;
}

/**
 * @param {import('./history.js').LoadedHistory} history
 * @param {HandPot} pot
 * @param {string} label
 * @param {string|null|undefined} handRank
 */
function renderPotResult(history, pot, label, handRank) {
  return html`<div class="pot-result">
    ${label ? html`<div class="pot-label">${label}</div>` : ""}
    ${pot.player_wins.map((win) => renderWin(history, win))}
    ${handRank ? html`<div class="showdown-hand">${handRank}</div>` : ""}
    ${renderShowdownCards(pot.winning_cards)}
  </div>`;
}

/**
 * @param {import('./history.js').LoadedHistory} history
 * @param {HandPot} pot
 */
function renderReturnedBet(history, pot) {
  return pot.player_wins.map(
    (win) =>
      html`<div class="pot-result">
        Uncalled
        <span class="winner-amount">${formatCurrency(win.win_amount)}</span>
        returned to
        <span class="winner-name">${history.getPlayerName(win.player_id)}</span>
      </div>`,
  );
}

/**
 * Each pot with who won it, main pot first. The main pot names the hand an
 * uncontested winner showed, which its file leaves out.
 * @param {import('./history.js').LoadedHistory} history
 * @param {string} status
 */
function renderResult(history, status) {
  const pots = history.hand.pots;
  const contested = pots.filter((pot, index) => !isReturnedBet(pot, index));
  const returned = pots.filter(isReturnedBet);
  return html`<div class="result-entry ${status}">
    ${contested.map((pot, index) =>
      renderPotResult(
        history,
        pot,
        potLabel(index, contested.length),
        index === 0 ? history.view?.winnerMessage?.handRank : pot.winning_hand,
      ),
    )}
    ${returned.map((pot) => renderReturnedBet(history, pot))}
  </div>`;
}

/**
 * @param {import('./history.js').LoadedHistory} history
 * @param {import('../backend/poker/hand-history/view.js').HandAction} action
 */
function renderAction(history, action) {
  const actionStepIndex = getReplayStepIndexForAction(
    history,
    action.action_number,
  );
  const status = getReplayEntryStatus(history, actionStepIndex);
  const isYou = action.player_id === history.playerId;
  const playerName = history.getPlayerName(action.player_id);

  return html`
    <div class="action-item ${status}">
      <span class="action-player ${isYou ? "you" : ""}">${playerName}</span>
      ${action.action}
      ${
        action.cards?.length
          ? html`<span class="action-cards"
              >${action.cards.map(
                (card) =>
                  html`<phg-card
                    .card=${card}
                    noAnimation
                    size="medium"
                  ></phg-card>`,
              )}</span
            >`
          : ""
      }
      ${
        action.amount
          ? html`<span class="action-amount"
              >${formatCurrency(action.amount)}</span
            >`
          : ""
      }
    </div>
  `;
}

/** @param {import('../backend/poker/deck.js').Card[] | undefined} cards */
function renderStreetCards(cards) {
  if (!cards) return "";
  return html`<div class="street-cards">
    ${cards.map(
      (card) =>
        html`<phg-card .card=${card} noAnimation size="medium"></phg-card>`,
    )}
  </div>`;
}

/**
 * @param {import('./history.js').LoadedHistory} history
 * @param {import('../backend/poker/hand-history/view.js').HandRound} round
 */
function getRoundReplayState(history, round) {
  const streetName = round.street;
  const streetStatus = getReplayEntryStatus(
    history,
    getReplayStepIndexForStreet(history, streetName),
    streetName,
  );
  return { streetName, streetStatus };
}

/**
 * @param {import('./history.js').LoadedHistory} history
 * @param {import('../backend/poker/hand-history/view.js').HandRound} round
 * @param {boolean} showResult
 */
function renderRoundActions(history, round, showResult) {
  const actions = round.actions.filter(
    (action) => action.action !== "Dealt Cards",
  );
  const resultStatus = getReplayEntryStatus(
    history,
    history.replay.steps.length - 1,
  );
  return html`<div class="action-list">
    ${actions.map((action) => renderAction(history, action))}
    ${showResult ? renderResult(history, resultStatus) : ""}
  </div>`;
}

/**
 * @param {import('./history.js').LoadedHistory} history
 * @param {import('../backend/poker/hand-history/view.js').HandRound} round
 * @param {number} roundIndex
 * @param {number} roundCount
 */
function renderRound(history, round, roundIndex, roundCount) {
  const { streetName, streetStatus } = getRoundReplayState(history, round);
  const isLastRound = roundIndex === roundCount - 1;

  return html`
    <div class="street ${streetStatus}">
      <div class="street-header ${streetStatus}">${streetName}</div>
      ${renderStreetCards(round.cards)}
      ${renderRoundActions(history, round, isLastRound)}
    </div>
  `;
}

/**
 * @param {import("./history.js").LoadedHistory} history
 * @param {{ minHeight: number, maxHeight: number, height: number }} aria
 */
export function renderHistoryTimeline(history, aria) {
  const rounds = history.hand.rounds;
  return html`
    <div
      class="timeline-panel"
      style=${
        history.timelineHeight === undefined
          ? ""
          : `--timeline-height: ${history.timelineHeight}px`
      }
    >
      <div
        class="timeline-resize-handle"
        role="separator"
        aria-label="Resize action history"
        aria-orientation="horizontal"
        aria-valuemin=${aria.minHeight}
        aria-valuemax=${aria.maxHeight}
        aria-valuenow=${aria.height}
        tabindex="0"
        @pointerdown=${history.handleTimelineResizeStart}
        @keydown=${history.handleTimelineResizeKeydown}
        title="Drag to resize action history"
      >
        <span class="timeline-resize-grip"></span>
      </div>
      <div class="timeline">
        <div class="timeline-content">
          ${rounds.map((round, index) =>
            renderRound(history, round, index, rounds.length),
          )}
        </div>
      </div>
    </div>
  `;
}
