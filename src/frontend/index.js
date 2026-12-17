import { configureResponsiveDrawer } from "./responsive-drawer.js";
import { dispatchNavigate } from "./dispatch-navigate.js";
import { getDisplayBigBlind } from "./currency.js";
import { html, LitElement } from "lit";
import { getMttPath, getTablePath } from "../shared/routes.js";
import * as Audio from "./audio.js";
import "./card.js";
import "./board.js";
import "./seat.js";
import { visualSeat } from "./table-layout.js";
import { findOwnSeat, getDealTurns } from "./seat-utils.js";
import "./action-panel.js";
import "./modal.js";
import "./ranking-panel.js";
import "./hand-rankings-panel.js";
import "./tournament-levels-panel.js";
import {
  snapshotBetPositions,
  animateBetCollection,
} from "./bet-collection.js";
import { renderDrawer } from "./drawer.js";
import {
  renderRankingModal,
  renderHandRankingsModal,
  renderTournamentLevelsModal,
  renderEmoteModal,
} from "./game-modals.js";
import {
  openOpponentRange,
  renderBotOpponentRangeModal,
} from "./bot-opponent-range-modal.js";
import * as GameModals from "./game-modal-actions.js";
import { renderInfoBar } from "./game-info-bar.js";
import { titleTabAfterTable } from "./table-title.js";
import { renderActionPanel } from "./game-action-panel.js";
import { renderTableChat, TableChatController } from "./game-table-chat.js";
import { VoiceTalk } from "./voice-talk.js";

/** @typedef {HTMLElement & { showEmote: (emoji: string) => void, showChat: (message: string) => void, showTalking: (delay: number, duration: number) => void, setTalking: (talking: boolean) => void }} SeatElement */
/** @typedef {import("../backend/game-routes.js").UserResponse} User */
/** @typedef {import("./app-websocket.js").TableTalk} SocialMessage */
/** @typedef {import("../backend/client-message.js").ClientMessageInput} ClientMessageInput */
/** @typedef {import("../shared/routes.js").LiveTableKind} GameKind */
/** @typedef {import("../backend/poker/player-view.js").PlayerView} PlayerView */
/** @typedef {import("../backend/poker/player-view.js").ViewHand} ViewHand */
/** @typedef {import("lit").PropertyValues<Game>} PropertyValues */

/** @param {PlayerView["seats"]} seats */
function findWinningCards(seats) {
  for (const seat of seats) {
    if (!seat.empty && seat.winningCards) return seat.winningCards;
  }
  return undefined;
}

/**
 * @param {PlayerView | undefined} previous
 * @param {PlayerView} game
 */
function ownTurnStarted(previous, game) {
  const own = findOwnSeat(game.seats);
  return (
    own !== undefined &&
    game.hand.actingSeat === own.index &&
    previous?.hand.actingSeat !== own.index
  );
}

export class Game extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      gameId: { type: String, attribute: "game-id" },
      gameKind: { type: String },
      tournamentId: { type: String },
      mttTournament: { type: Object },
      tournamentFinishPosition: { type: Number },
      connectionStatus: { type: String },
      actionPending: { type: Boolean },
      game: { type: Object },
      socialAction: { type: Object },
      tableLog: { type: Array },
      user: { type: Object },
      showRanking: { type: Boolean },
      showHandRankings: { type: Boolean },
      showTournamentLevels: { type: Boolean },
      showEmotePicker: { type: Boolean },
      opponentRange: { type: Object },
      volume: { type: Number },
      vibration: { type: Boolean },
      _drawerOpen: { type: Boolean, state: true },
      _copied: { type: Boolean, state: true },
    };
  }

  constructor() {
    super();
    /** @type {string | undefined} */
    this.gameId = undefined;
    /** @type {GameKind} */
    this.gameKind = "cash";
    /** @type {string | undefined} */
    this.tournamentId = undefined;
    /** @type {import("../backend/mtt.js").ManagedTournamentView | undefined} */
    this.mttTournament = undefined;
    /** @type {number | undefined} */
    this.tournamentFinishPosition = undefined;
    /** @type {import("./app.js").App["gameConnectionStatus"]} */
    this.connectionStatus = "connected";
    this.actionPending = false;
    /** @type {PlayerView | undefined} */
    this.game = undefined;
    /** @type {SocialMessage | undefined} */
    this.socialAction = undefined;
    /** @type {import("../backend/poker/table-log.js").TableLogEntry[]} */
    this.tableLog = [];
    this.tableChat = new TableChatController(this);
    this.voiceTalk = new VoiceTalk(this);
    this.addEventListener("open-emote-picker", () => {
      this.openEmotePicker();
    });
    this.addEventListener("voice-talk-start", () => {
      this.voiceTalk.start();
    });
    this.addEventListener("voice-talk-stop", () => {
      this.voiceTalk.stop();
    });
    // Docking or undocking the chat moves the mic to a new button, and the
    // old one, gone, never hears the press end.
    this.tableChat.docked.addEventListener("change", () => {
      this.voiceTalk.stop();
    });
    // The speaker hears no clip of their own, so their seat shows them
    // talking while the microphone records, as everyone else's later does.
    this.addEventListener("voice-recording", (event) => {
      const recording = /** @type {CustomEvent<boolean>} */ (event).detail;
      const seat = /** @type {SeatElement | null} */ (
        this.querySelector("phg-seat.current-player")
      );
      seat?.setTalking(recording);
    });
    /** @type {User | undefined} */
    this.user = undefined;
    this.showRanking = false;
    this.showHandRankings = false;
    this.showTournamentLevels = false;
    this.showEmotePicker = false;
    /**
     * @type {{ status: "loading", seat: number }
     *   | { status: "loaded", seat: number, range: import("../backend/bot-opponent-range.js").BotOpponentRange }
     *   | { status: "error", seat: number, message: string }
     *   | undefined}
     */
    this.opponentRange = undefined;
    this.volume = 0.75; // Default, will be overwritten by user settings
    this.vibration = true;
    this._drawerOpen = false;
    this._copied = false;
    /** @type {MediaQueryList | undefined} */
    this._mql = undefined;
    this.toggleDrawer = configureResponsiveDrawer(
      this,
      "(min-width: 1000px) and (min-height: 600px)",
    );
    Audio.setVolume(this.volume);
    Audio.setVibrationEnabled(this.vibration);
  }

  closeMobileDrawer() {
    if (!this._mql?.matches) this._drawerOpen = false;
  }

  async copyGameLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      this._copied = true;
      setTimeout(() => {
        this._copied = false;
      }, 2000);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  }

  async shareGameLink() {
    try {
      await navigator.share({
        title: "Join my poker game",
        url: window.location.href,
      });
    } catch (err) {
      console.error("Failed to share:", err);
    }
  }

  _syncSettingsFromUser() {
    if (!this.user) return;

    const user = this.user;
    const userVolume = user.settings.volume;
    if (userVolume !== this.volume) {
      this.volume = userVolume;
      Audio.setVolume(this.volume);
    }

    const userVibration = user.settings.vibration;
    if (userVibration !== this.vibration) {
      this.vibration = userVibration;
      Audio.setVibrationEnabled(this.vibration);
    }
  }

  /** @param {ClientMessageInput} message */
  send(message) {
    this.dispatchEvent(
      new CustomEvent("game-action", {
        detail: message,
        bubbles: true,
      }),
    );
  }

  /** @param {CustomEvent<ClientMessageInput>} e */
  handleGameAction(e) {
    e.stopPropagation();
    if (e.detail.action === "sit") Audio.resume();
    this.send(e.detail);
  }

  /** @param {string} emoji */
  sendEmote(emoji) {
    this.send({ action: "emote", emoji });
    this.showEmotePicker = false;
  }

  openEmotePicker() {
    this.showEmotePicker = true;
  }

  closeEmotePicker() {
    this.showEmotePicker = false;
  }

  _ownSeat() {
    return this.game && findOwnSeat(this.game.seats)?.seat;
  }

  _getSitOutState() {
    const seat = this._ownSeat();
    if (!seat) return;
    if (seat.sittingOut) return "sittingOut";
    if (seat.pendingSitOut) return "pendingSitOut";
    return "active";
  }

  leaveTable() {
    this.send({ action: "leave" });
  }

  /**
   * Ends this bot table on the server, then returns to Learn. Home would
   * redirect back to the table while the app is still connected to it.
   */
  async leaveBotTable() {
    const response = await fetch("/api/learn/bots", { method: "DELETE" });
    if (!response.ok) {
      throw new Error(`leaving the bot table failed: ${response.status}`);
    }
    dispatchNavigate(this, "/learn", { replace: true });
  }

  toggleSitOut() {
    const seat = this._ownSeat();
    if (!this.game || !seat) return;

    if (seat.pendingSitOut) {
      this.send({ action: "cancelSitOut" });
    } else {
      this.send({ action: "sitOut" });
      if (this.game.hand.phase !== "waiting" && !seat.folded) {
        this.dispatchEvent(
          new CustomEvent("toast", {
            detail: { message: "You will sit out after this hand" },
            bubbles: true,
          }),
        );
      }
    }
  }

  hasRecordedHands() {
    return (this.game?.handNumber ?? 0) > 0;
  }

  openTournamentLobby() {
    if (this.gameKind !== "mtt" || !this.tournamentId) return;
    dispatchNavigate(this, getMttPath(this.tournamentId), {
      allowMttLobby: true,
    });
  }

  /** @param {import("../backend/id.js").Id} tableId */
  openTournamentTable(tableId) {
    if (this.gameKind !== "mtt" || !this.tournamentId) return;
    dispatchNavigate(this, getTablePath("mtt", tableId, this.tournamentId));
  }

  /** @param {PlayerView} game */
  getMySeatInfo(game) {
    const own = findOwnSeat(game.seats);
    if (!own) {
      return {
        seatIndex: undefined,
        actions: [],
        bustedPosition: this.tournamentFinishPosition,
        isWinner: false,
      };
    }
    return {
      seatIndex: own.index,
      actions: own.seat.actions,
      bustedPosition: own.seat.bustedPosition,
      isWinner: game.tournament?.winner === own.index,
    };
  }

  /**
   * @param {ViewHand | undefined} prev
   * @param {ViewHand} curr
   */
  _checkTurnAlerts(prev, curr) {
    if (curr.actingSeat !== prev?.actingSeat) {
      Audio.playTurnSound();
      Audio.playTurnVibration();
    }
    if (prev?.clockRemaining === undefined && curr.clockRemaining !== undefined)
      Audio.playClockSound();
  }

  /** @param {PropertyValues} changedProperties */
  willUpdate(changedProperties) {
    if (
      changedProperties.has("game") ||
      changedProperties.has("mttTournament")
    ) {
      titleTabAfterTable(this);
    }
    if (!changedProperties.has("game") || !this.game) return;
    if (ownTurnStarted(changedProperties.get("game"), this.game)) {
      this.tableChat.closeSheet();
    }
    if (this.game.hand.collectingBets) {
      const bets = this.game.seats
        .map((s, i) => ({ index: i, bet: s.empty ? 0 : s.bet }))
        .filter((b) => b.bet > 0);
      if (bets.length > 0) {
        this._pendingCollection = snapshotBetPositions(this, bets);
      }
    }
  }

  _flushPendingCollection() {
    const sources = this._pendingCollection;
    if (!sources) return;
    this._pendingCollection = undefined;
    const container = /** @type {HTMLElement|undefined} */ (
      this.querySelector("#container")
    );
    if (container) animateBetCollection(container, sources);
  }

  /** @param {SocialMessage} socialAction */
  _applySocialAction(socialAction) {
    const seatEl = /** @type {SeatElement|null} */ (
      this.querySelector(`phg-seat[data-seat="${socialAction.seat}"]`)
    );
    if (!seatEl) return;

    if (socialAction.action === "emote") {
      seatEl.showEmote(socialAction.emoji);
    } else if (socialAction.action === "voice") {
      seatEl.showTalking(socialAction.delay, socialAction.duration);
    } else {
      seatEl.showChat(socialAction.message);
    }
  }

  /** @param {PropertyValues} changedProperties */
  _handleUserSettingsUpdate(changedProperties) {
    if (changedProperties.has("user") && this.user) {
      this._syncSettingsFromUser();
    }
  }

  /** @param {PropertyValues} changedProperties */
  _handleSocialActionUpdate(changedProperties) {
    if (changedProperties.has("socialAction") && this.socialAction) {
      this._applySocialAction(this.socialAction);
    }
  }

  /** @param {PropertyValues} changedProperties */
  _handleGameUpdate(changedProperties) {
    if (!changedProperties.has("game") || !this.game) return;
    const own = findOwnSeat(this.game.seats);
    const curr = this.game.hand;
    if (own && curr.actingSeat === own.index) {
      this._checkTurnAlerts(changedProperties.get("game")?.hand, curr);
    }
    this._flushPendingCollection();
  }

  /** @param {PropertyValues} changedProperties */
  updated(changedProperties) {
    this._handleUserSettingsUpdate(changedProperties);
    this._handleSocialActionUpdate(changedProperties);
    this._handleGameUpdate(changedProperties);
  }

  get displayBigBlind() {
    return getDisplayBigBlind(
      this.user?.settings,
      this.game?.blinds.big,
      this.gameKind === "bots",
    );
  }

  renderLoading() {
    return html`
      ${renderDrawer(this)}
      <div id="wrapper">
        <div id="container">
          <div class="loading-state">Loading ...</div>
        </div>
      </div>
    `;
  }

  render() {
    const game = this.game;
    if (!game) return this.renderLoading();

    const seatInfo = this.getMySeatInfo(game);
    const isSeated = seatInfo.seatIndex !== undefined;
    const canSit =
      this.gameKind !== "mtt" &&
      this.gameKind !== "bots" &&
      !isSeated &&
      game.seats.some((s) => s.empty);
    const dealTurns = getDealTurns(game.seats, game.button);

    return html`
      ${renderDrawer(this)}
      <div id="wrapper">
        <phg-table-layout>
          <div id="container" class="table-surface">
            <phg-board
              .displayBigBlind=${this.displayBigBlind}
              .board=${game.board}
              .hand=${game.hand}
              .countdown=${game.countdown}
              .handNumber=${game.handNumber}
              .winnerMessage=${game.winnerMessage}
              .winningCards=${findWinningCards(game.seats)}
              .tournament=${game.tournament}
              .seats=${game.seats}
              @show-hand-rankings=${() => {
                GameModals.openHandRankings(this);
              }}
            ></phg-board>
            <div id="seats" data-table-size="${game.seats.length}">
              ${game.seats.map((seat, i) =>
                seat.empty && isSeated
                  ? ""
                  : html`<phg-seat
                      data-seat="${i}"
                      data-slot="${visualSeat(i, game.seats)}"
                      data-table-size="${game.seats.length}"
                      .seat=${seat}
                      .displayBigBlind=${this.displayBigBlind}
                      .seatNumber=${i}
                      .deal=${dealTurns[i]}
                      .isButton=${game.button === i}
                      .hideBet=${game.hand.collectingBets}
                      .clockRemaining=${
                        !seat.empty && seat.isActing
                          ? game.hand.clockRemaining
                          : undefined
                      }
                      @seat-settings=${() => {
                        GameModals.openSettings(this);
                      }}
                      @seat-range=${(
                        /** @type {CustomEvent<{ seat: number }>} */ event,
                      ) => {
                        void openOpponentRange(this, event.detail.seat);
                      }}
                      @toggle-show-card=${(
                        /** @type {CustomEvent<{ index: 0 | 1 }>} */ event,
                      ) => {
                        event.stopPropagation();
                        this.send({
                          action: "toggleShowCard",
                          card: event.detail.index,
                        });
                      }}
                    ></phg-seat>`,
              )}
            </div>
          </div>
        </phg-table-layout>
        <div id="controls">
          ${renderTableChat(
            this,
            this.connectionStatus === "connected" &&
              seatInfo.actions.some(({ action }) => action === "chat"),
          )}
          ${renderActionPanel(this, game, seatInfo, canSit)}
        </div>
        ${renderInfoBar(game, this.gameKind, () => {
          GameModals.openTournamentLevels(this);
        })}
        ${renderRankingModal(this)} ${renderHandRankingsModal(this)}
        ${renderTournamentLevelsModal(this)} ${renderEmoteModal(this)}
        ${renderBotOpponentRangeModal(this)}
      </div>
    `;
  }
}

customElements.define("phg-game", Game);
