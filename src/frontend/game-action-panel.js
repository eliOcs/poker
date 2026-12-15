import { html } from "lit";
import { getMttPath } from "../shared/routes.js";
import { findOwnSeat } from "./seat-utils.js";

/** @typedef {import("../backend/poker/player-view.js").PlayerView} PlayerView */

/** Actions the table chat offers rather than the action panel. */
const TABLE_TALK = new Set(["chat", "emote"]);

/** @param {import('./index.js').Game} host */
function registerTournament(host) {
  host.dispatchEvent(
    new CustomEvent(host.user?.email ? "mtt-action" : "navigate", {
      detail: host.user?.email
        ? { action: "register" }
        : {
            // Only MTT tables, which know their tournament, offer registration.
            path: `${getMttPath(/** @type {string} */ (host.tournamentId))}?action=register&modal=sign-up`,
            allowMttLobby: true,
          },
      bubbles: true,
    }),
  );
}

/**
 * @param {import('./index.js').Game} host
 * @returns {boolean}
 */
function isGuest(host) {
  return !host.user?.email;
}

/**
 * @param {import('./index.js').Game} host
 * @returns {string}
 */
function getRegisterLabel(host) {
  const tournament = host.gameKind === "mtt" ? host.mttTournament : undefined;
  if (!tournament?.actions.canRegister) return "";
  return tournament.status === "running" ? "Late Register" : "Register";
}

/**
 * @param {PlayerView} game
 */
function getPreActionProps(game) {
  const ownSeat = findOwnSeat(game.seats)?.seat;
  return {
    phase: game.hand.phase,
    preAction: ownSeat?.preAction,
    decisionFeedback: ownSeat?.decisionFeedback,
    currentBet: game.hand.currentBet,
    myBet: ownSeat?.bet ?? 0,
  };
}

/**
 * @param {import('./index.js').Game} host - The Game component instance
 * @param {PlayerView} game
 * @param {ReturnType<import('./index.js').Game["getMySeatInfo"]>} seatInfo
 * @param {boolean} canSit
 * @returns {import("lit").TemplateResult}
 */
export function renderActionPanel(host, game, seatInfo, canSit) {
  const pre = getPreActionProps(game);
  return html`<phg-action-panel
    .actions=${
      host.connectionStatus === "connected"
        ? seatInfo.actions.filter(({ action }) => !TABLE_TALK.has(action))
        : []
    }
    .seatIndex=${seatInfo.seatIndex}
    .smallBlind=${game.blinds.small}
    .bigBlind=${game.blinds.big}
    .displayBigBlind=${host.displayBigBlind}
    .totalPot=${game.hand.totalPot}
    .tickMs=${game.tickMs}
    .phase=${pre.phase}
    .seatedCount=${game.seats.filter((s) => !s.empty).length}
    .canSit=${canSit}
    .buyIn=${game.tournament?.buyIn ?? 0}
    .bustedPosition=${seatInfo.bustedPosition}
    .isWinner=${seatInfo.isWinner}
    .preAction=${pre.preAction}
    .decisionFeedback=${pre.decisionFeedback}
    .currentBet=${pre.currentBet}
    .myBet=${pre.myBet}
    .connectionStatus=${host.connectionStatus}
    .actionPending=${host.actionPending}
    .isGuest=${isGuest(host)}
    .requiresRegistration=${host.gameKind === "mtt"}
    .registerLabel=${getRegisterLabel(host)}
    @game-action=${host.handleGameAction}
    @register-tournament=${() => {
      registerTournament(host);
    }}
  ></phg-action-panel>`;
}
