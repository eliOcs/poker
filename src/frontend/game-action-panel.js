import { html } from "lit";
import { getMttPath } from "../shared/routes.js";

function registerTournament(host) {
  host.dispatchEvent(
    new CustomEvent(host.user?.email ? "mtt-action" : "navigate", {
      detail: host.user?.email
        ? { action: "register" }
        : {
            path: `${getMttPath(host.tournamentId)}?action=register&modal=sign-up`,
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
  if (!tournament?.actions?.canRegister) return "";
  return tournament.status === "running" ? "Late Register" : "Register";
}

/**
 * @param {import('../backend/poker/player-view.js').PlayerView} game - The game state object
 * @param {number | undefined} seatIndex
 */
function getPreActionProps(game, seatIndex) {
  const viewSeat = seatIndex === undefined ? undefined : game.seats[seatIndex];
  const seat = viewSeat && !viewSeat.empty ? viewSeat : undefined;
  const ownSeat = seat?.isCurrentPlayer ? seat : undefined;
  const hand = game.hand;
  return {
    phase: hand.phase,
    preAction: ownSeat?.preAction,
    decisionFeedback: ownSeat?.decisionFeedback,
    currentBet: hand.currentBet,
    myBet: seat?.bet ?? 0,
  };
}

/**
 * @param {import('./index.js').Game} host - The Game component instance
 * @param {Array} actions
 * @param {number | undefined} seatIndex - The viewer's seat, if seated
 * @param {boolean} canSit
 * @param {number|undefined} bustedPosition
 * @param {boolean} isWinner
 * @returns {import("lit").TemplateResult}
 */
export function renderActionPanel(
  host,
  actions,
  seatIndex,
  canSit,
  bustedPosition,
  isWinner,
) {
  const pre = getPreActionProps(host.game, seatIndex);
  return html`<phg-action-panel
    .actions=${host.connectionStatus === "connected" ? actions : []}
    .seatIndex=${seatIndex}
    .smallBlind=${host.game.blinds?.small ?? 1}
    .bigBlind=${host.game.blinds?.big ?? 1}
    .displayBigBlind=${host.displayBigBlind}
    .totalPot=${host.game.hand?.totalPot ?? 0}
    .tickMs=${host.game.tickMs}
    .phase=${pre.phase}
    .seatedCount=${host.game.seats.filter((s) => !s.empty).length}
    .canSit=${canSit}
    .buyIn=${host.game.tournament?.buyIn ?? 0}
    .bustedPosition=${bustedPosition}
    .isWinner=${isWinner}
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
    @open-emote-picker=${host.openEmotePicker}
    @open-chat=${host.openChat}
  ></phg-action-panel>`;
}
