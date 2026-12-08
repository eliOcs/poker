import { LitElement } from "lit";
import { getChipDenomination } from "../shared/stakes.js";
import { renderActionPanel } from "./action-panel-render.js";
import { armChangedButtons } from "./action-panel-arming.js";
import "./currency-slider.js";
import "./card.js";

class ActionPanel extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      actions: { type: Array },
      seatIndex: { type: Number },
      betAmount: { type: Number },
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
    this.actions = [];
    this.seatIndex = undefined;
    this.betAmount = 0;
    this.smallBlind = 1;
    this.bigBlind = 1;
    this.displayBigBlind = 0;
    this.seatedCount = 0;
    this.bustedPosition = undefined;
    this.isWinner = false;
    this.canSit = false;
    this.buyIn = 0;
    this.totalPot = 0;
    this.phase = "preflop";
    this.preAction = undefined;
    this.decisionFeedback = undefined;
    this.currentBet = 0;
    this.myBet = 0;
    this.connectionStatus = "connected";
    this.actionPending = false;
    this.isGuest = false;
    this.requiresRegistration = false;
    this.registerLabel = "";
    this.tickMs = 1000;
    this._lastActionType = undefined;
    armChangedButtons(this);
  }

  get chipDenomination() {
    return getChipDenomination(this.smallBlind, this.bigBlind);
  }

  updated(changedProperties) {
    if (changedProperties.has("actions")) {
      // Detect action type to reset betAmount when context changes
      const actionTypes = this.actions.map((a) => a.action);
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
