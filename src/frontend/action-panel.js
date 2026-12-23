import { LitElement } from "lit";
import { getChipDenomination } from "../shared/stakes.js";
import { renderActionPanel } from "./action-panel-render.js";
import { armChangedButtons } from "./action-panel-arming.js";
import "./currency-slider.js";
import "./card.js";

/**
 * @typedef {import('../backend/poker/types.js').Cents} Cents
 * @typedef {"buyIn" | "betting" | "other"} ActionContext
 */

export class ActionPanel extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      actions: { type: Array },
      seatIndex: { type: Number },
      betAmount: { type: Number },
      suggestedAmount: { type: Number },
      smallBlind: { type: Number },
      bigBlind: { type: Number },
      displayBigBlind: { type: Number },
      seatedCount: { type: Number },
      bustedPosition: { type: Number },
      isWinner: { type: Boolean },
      canSit: { type: Boolean },
      buyIn: { type: Number },
      totalPot: { type: Number },
      phase: { type: String },
      preAction: { type: Object },
      decisionFeedback: { type: Object },
      currentBet: { type: Number },
      myBet: { type: Number },
      connectionStatus: { type: String },
      actionPending: { type: Boolean },
      isGuest: { type: Boolean },
      requiresRegistration: { type: Boolean },
      registerLabel: { type: String },
      tickMs: { type: Number },
    };
  }

  constructor() {
    super();
    /** @type {import('../backend/poker/player-view.js').PlayerAction[]} */
    this.actions = [];
    /** @type {import('../backend/poker/seat-index.js').SeatIndex|undefined} */
    this.seatIndex = undefined;
    /** @type {Cents} */
    this.betAmount = 0;
    /** @type {Cents | undefined} A bet or raise someone suggests, marked until the learner sizes it */
    this.suggestedAmount = undefined;
    /** @type {Cents} */
    this.smallBlind = 1;
    /** @type {Cents} */
    this.bigBlind = 1;
    /** @type {Cents} */
    this.displayBigBlind = 0;
    this.seatedCount = 0;
    /** @type {number|undefined} */
    this.bustedPosition = undefined;
    this.isWinner = false;
    this.canSit = false;
    /** @type {Cents} */
    this.buyIn = 0;
    /** @type {Cents} */
    this.totalPot = 0;
    /** @type {import('../backend/poker/game.js').Phase} */
    this.phase = "preflop";
    /** @type {import('../backend/poker/pre-action.js').PreAction|undefined} */
    this.preAction = undefined;
    /** @type {import('../backend/decision-feedback.js').DecisionFeedback|undefined} */
    this.decisionFeedback = undefined;
    /** @type {Cents} */
    this.currentBet = 0;
    /** @type {Cents} */
    this.myBet = 0;
    /** @type {import("./app.js").App["gameConnectionStatus"]} */
    this.connectionStatus = "connected";
    this.actionPending = false;
    this.isGuest = false;
    this.requiresRegistration = false;
    this.registerLabel = "";
    this.tickMs = 1000;
    /** @type {ActionContext|undefined} */
    this._lastActionType = undefined;
    armChangedButtons(this);
  }

  get chipDenomination() {
    return getChipDenomination(this.smallBlind, this.bigBlind);
  }

  /** @param {import('lit').PropertyValues<ActionPanel>} changedProperties */
  updated(changedProperties) {
    if (changedProperties.has("actions")) {
      // Detect action type to reset betAmount when context changes
      const actionTypes = this.actions.map((a) => a.action);
      /** @type {ActionContext} */
      const currentType = actionTypes.includes("buyIn")
        ? "buyIn"
        : actionTypes.includes("bet") || actionTypes.includes("raise")
          ? "betting"
          : "other";

      if (this._lastActionType && this._lastActionType !== currentType) {
        this.betAmount = 0;
      }
      this._lastActionType = currentType;
    }
  }

  /** @param {import("../backend/client-message.js").ClientMessageInput} action */
  sendAction(action) {
    this.dispatchEvent(
      new CustomEvent("game-action", {
        detail: action,
        bubbles: true,
      }),
    );
  }

  render() {
    return renderActionPanel(this);
  }
}

customElements.define("phg-action-panel", ActionPanel);
