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
import { findOwnSeatIndex, getDealTurns } from "./seat-utils.js";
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
  renderChatModal,
} from "./game-modals.js";
import { gameModalActions } from "./game-modal-actions.js";
import { renderInfoBar } from "./game-info-bar.js";
import { renderActionPanel } from "./game-action-panel.js";

/** @typedef {HTMLElement & { showEmote: (emoji: string) => void, showChat: (message: string) => void }} SeatElement */
/** @typedef {import("../backend/game-routes.js").UserResponse} User */
/** @typedef {import("../backend/ws-json.js").SocialMessage} SocialMessage */
/** @typedef {import("../backend/client-message.js").ClientMessageInput} ClientMessageInput */
/** @typedef {import("../shared/routes.js").LiveTableKind} GameKind */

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
      user: { type: Object },
      showRanking: { type: Boolean },
      showHandRankings: { type: Boolean },
      showTournamentLevels: { type: Boolean },
      showEmotePicker: { type: Boolean },
      showChat: { type: Boolean },
      volume: { type: Number },
      vibration: { type: Boolean },
      _drawerOpen: { type: Boolean, state: true },
      _copied: { type: Boolean, state: true },
    };
  }

  constructor() {
    super();
    this.gameId = undefined;
    /** @type {GameKind} */
    this.gameKind = "cash";
    this.tournamentId = undefined;
    this.mttTournament = undefined;
    this.tournamentFinishPosition = undefined;
    this.connectionStatus = "connected";
    this.actionPending = false;
    this.game = undefined;
    /** @type {SocialMessage | undefined} */
    this.socialAction = undefined;
    /** @type {User | undefined} */
    this.user = undefined;
    this.showRanking = false;
    this.showHandRankings = false;
    this.showTournamentLevels = false;
    this.showEmotePicker = false;
    this.showChat = false;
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

  openChat() {
    this.showChat = true;
  }

  closeChat() {
    this.showChat = false;
  }

  sendChat(message) {
    const trimmed = message.trim();
    if (!trimmed) return;
    this.send({ action: "chat", message: trimmed });
    this.showChat = false;
  }

  _getSitOutState() {
    if (!this.game) return;
    const { seatIndex } = this.getMySeatInfo();
    if (seatIndex === undefined) return;
    const seat = this.game.seats[seatIndex];
    if (seat.sittingOut) return "sittingOut";
    if (seat.pendingSitOut) return "pendingSitOut";
    return "active";
  }

  leaveTable() {
    const { seatIndex } = this.getMySeatInfo();
    if (seatIndex === undefined) return;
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
    const { seatIndex } = this.getMySeatInfo();
    if (seatIndex === undefined) return;
    const seat = this.game.seats[seatIndex];

    if (seat.pendingSitOut) {
      this.send({ action: "cancelSitOut" });
    } else {
      this.send({ action: "sitOut" });
      const phase = this.game.hand?.phase;
      if (phase && phase !== "waiting" && !seat.folded) {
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

  openTournamentTable(tableId) {
    if (this.gameKind !== "mtt" || !this.tournamentId) return;
    dispatchNavigate(this, getTablePath("mtt", tableId, this.tournamentId));
  }

  openTournamentLevels() {
    gameModalActions.openTournamentLevels.call(this);
  }

  getMySeatInfo() {
    const seatIndex = findOwnSeatIndex(this.game.seats);
    if (seatIndex === undefined) {
      return {
        seatIndex,
        actions: [],
        bustedPosition: this.tournamentFinishPosition,
        isWinner: false,
      };
    }
    const seat = this.game.seats[seatIndex];
    const isWinner = this.game.tournament?.winner === seatIndex;
    return {
      seatIndex,
      actions: seat.actions ?? [],
      bustedPosition: seat.bustedPosition,
      isWinner,
    };
  }

  isPlayerSeated() {
    return this.game.seats.some((s) => s.isCurrentPlayer && !s.empty);
  }

  _checkTurnAlerts(prev, curr) {
    if (curr.actingSeat !== prev.actingSeat) {
      Audio.playTurnSound();
      Audio.playTurnVibration();
    }
    if (
      (prev.clockRemaining ?? undefined) === undefined &&
      (curr.clockRemaining ?? undefined) !== undefined
    )
      Audio.playClockSound();
  }

  willUpdate(changedProperties) {
    if (!changedProperties.has("game") || !this.game) return;
    if (this.game.hand?.collectingBets) {
      const bets = this.game.seats
        .map((s, i) => ({ index: i, bet: s.empty ? 0 : (s.bet ?? 0) }))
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
    } else {
      seatEl.showChat(socialAction.message);
    }
  }

  _handleUserSettingsUpdate(changedProperties) {
    if (changedProperties.has("user") && this.user) {
      this._syncSettingsFromUser();
    }
  }

  _handleSocialActionUpdate(changedProperties) {
    if (changedProperties.has("socialAction") && this.socialAction) {
      this._applySocialAction(this.socialAction);
    }
  }

  _handleGameUpdate(changedProperties) {
    if (!changedProperties.has("game") || !this.game) return;
    const { seatIndex } = this.getMySeatInfo();
    const prev = changedProperties.get("game")?.hand ?? {};
    const curr = this.game.hand ?? {};
    if (seatIndex !== undefined && curr.actingSeat === seatIndex) {
      this._checkTurnAlerts(prev, curr);
    }
    this._flushPendingCollection();
  }

  updated(changedProperties) {
    this._handleUserSettingsUpdate(changedProperties);
    this._handleSocialActionUpdate(changedProperties);
    this._handleGameUpdate(changedProperties);
  }

  getWinningCards() {
    return this.game.seats.find((s) => !s.empty && s.winningCards)
      ?.winningCards;
  }

  get displayBigBlind() {
    return getDisplayBigBlind(
      this.user?.settings,
      this.game?.blinds?.big,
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
    if (!this.game) return this.renderLoading();

    const { seatIndex, actions, bustedPosition, isWinner } =
      this.getMySeatInfo();
    const isSeated = this.isPlayerSeated();
    const canSit =
      this.gameKind !== "mtt" &&
      this.gameKind !== "bots" &&
      !isSeated &&
      this.game.seats.some((s) => s.empty);
    const dealTurns = getDealTurns(this.game.seats, this.game.button);

    return html`
      ${renderDrawer(this)}
      <div id="wrapper">
        <phg-table-layout>
          <div id="container" class="table-surface">
            <phg-board
              .displayBigBlind=${this.displayBigBlind}
              .board=${this.game.board}
              .hand=${this.game.hand}
              .countdown=${this.game.countdown}
              .handNumber=${this.game.handNumber}
              .winnerMessage=${this.game.winnerMessage}
              .winningCards=${this.getWinningCards()}
              .tournament=${this.game.tournament}
              .seats=${this.game.seats}
              @show-hand-rankings=${() => {
                gameModalActions.openHandRankings.call(this);
              }}
            ></phg-board>
            <div id="seats" data-table-size="${this.game.seats.length}">
              ${this.game.seats.map((seat, i) =>
                seat.empty && isSeated
                  ? ""
                  : html`<phg-seat
                      data-seat="${i}"
                      data-slot="${visualSeat(i, this.game.seats)}"
                      data-table-size="${this.game.seats.length}"
                      .seat=${seat}
                      .displayBigBlind=${this.displayBigBlind}
                      .seatNumber=${i}
                      .deal=${dealTurns[i]}
                      .isButton=${this.game.button === i}
                      .hideBet=${!!this.game.hand?.collectingBets}
                      .clockRemaining=${
                        seat.isActing
                          ? this.game.hand?.clockRemaining
                          : undefined
                      }
                      @seat-settings=${() => {
                        gameModalActions.openSettings.call(this);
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
        ${renderActionPanel(
          this,
          actions,
          seatIndex,
          canSit,
          bustedPosition,
          isWinner,
        )}
        ${renderInfoBar(this.game, this.gameKind, () => {
          this.openTournamentLevels();
        })}
        ${renderRankingModal(this)} ${renderHandRankingsModal(this)}
        ${renderTournamentLevelsModal(this)} ${renderEmoteModal(this)}
        ${renderChatModal(this)}
      </div>
    `;
  }
}

Object.assign(Game.prototype, gameModalActions);

customElements.define("phg-game", Game);
