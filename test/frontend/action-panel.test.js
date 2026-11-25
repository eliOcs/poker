import { fixture, expect, html } from "@open-wc/testing";
import {
  MockWebSocket,
  createMockGameState,
  createMockGameWithPlayers,
  createMockGameAtFlop,
  createMockGameWithBuyIn,
  mockOpponentSeat,
  mockEmptySeat,
  mockOccupiedSeat,
} from "./setup.js";

// Helper to find button.button by text content
function findButtonByText(root, text) {
  const buttons = root.querySelectorAll("button.button");
  for (const btn of buttons) {
    if (btn.textContent.includes(text)) {
      return btn;
    }
  }
  return null;
}

function findButtonByExactText(root, text) {
  const buttons = root.querySelectorAll("button.button");
  for (const btn of buttons) {
    if (btn.textContent.trim() === text) {
      return btn;
    }
  }
  return null;
}

// Helper to get currency slider's internal range input
async function getCurrencySliderRange(actionPanel) {
  const currencySlider = actionPanel.querySelector("phg-currency-slider");
  if (!currencySlider) return null;
  await currencySlider.updateComplete;
  return currencySlider.querySelector('input[type="range"]');
}

describe("phg-action-panel", () => {
  let element;

  beforeEach(async () => {
    element = await fixture(html`<phg-game game-id="test123"></phg-game>`);
  });

  afterEach(() => {
    globalThis.WebSocket = MockWebSocket;
  });

  describe("renderActions", () => {
    it('shows "Waiting for your turn" when no actions available', async () => {
      element.game = createMockGameState({
        seats: [
          { ...mockOpponentSeat, isCurrentPlayer: true },
          { ...mockOpponentSeat, isCurrentPlayer: false },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
        ],
      });
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;
      expect(actionPanel.textContent).to.include("Waiting for your turn");
    });

    describe("decision feedback", () => {
      const decisionFeedback = {
        grade: "suboptimal",
        strategy: [
          { action: "fold", frequency: 0.02 },
          { action: "call", frequency: 0.98 },
        ],
        chosen: 0,
      };

      async function renderOwnSeat(ownSeat) {
        element.game = createMockGameState({
          seats: [
            { ...mockOpponentSeat, ...ownSeat, isCurrentPlayer: true },
            { ...mockOpponentSeat, isCurrentPlayer: false },
          ],
        });
        await element.updateComplete;
        const actionPanel = element.querySelector("phg-action-panel");
        await actionPanel.updateComplete;
        return actionPanel;
      }

      it("grades the last decision in place of the waiting message", async () => {
        const actionPanel = await renderOwnSeat({ decisionFeedback });

        expect(actionPanel.textContent).to.include("Not optimal");
        expect(actionPanel.textContent).not.to.include("Waiting for your turn");
      });

      it("drops the grade once it is the player's turn again", async () => {
        const actionPanel = await renderOwnSeat({
          decisionFeedback,
          actions: [{ action: "fold" }, { action: "call", amount: 50 }],
        });

        expect(findButtonByText(actionPanel, "Call")).to.exist;
        expect(actionPanel.querySelector(".decision-feedback")).to.equal(null);
      });
    });

    it("renders buyIn slider with min/max from action", async () => {
      element.game = createMockGameWithBuyIn();
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const slider = await getCurrencySliderRange(actionPanel);
      expect(slider).to.exist;
      // min=20 BB * 5000 cents = 100000, max=100 BB * 5000 cents = 500000
      expect(slider.min).to.equal("100000");
      expect(slider.max).to.equal("500000");

      const buyInButton = findButtonByText(actionPanel, "Buy In");
      expect(buyInButton).to.exist;
      expect(buyInButton.textContent).to.include("Buy In");
    });

    it("displays buyIn amount as stack (BB count * big blind)", async () => {
      element.game = createMockGameWithBuyIn();
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const buyInButton = findButtonByText(actionPanel, "Buy In");
      expect(buyInButton).to.exist;
      // default=80 BB, bigBlind=50, so initial display should be $4,000
      expect(buyInButton.textContent).to.include("$4,000");
    });

    it("updates buyIn stack display when slider changes", async () => {
      element.game = createMockGameWithBuyIn();
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const currencySlider = actionPanel.querySelector("phg-currency-slider");
      // 50 BB * 5000 cents = 250000 cents = $2,500
      currencySlider.dispatchEvent(
        new CustomEvent("value-changed", { detail: { value: 250000 } }),
      );
      await actionPanel.updateComplete;

      const buyInButton = findButtonByText(actionPanel, "Buy In");
      expect(buyInButton.textContent).to.include("$2,500");
    });

    it("uses fallback values for buyIn when action properties missing", async () => {
      element.game = createMockGameWithBuyIn();
      // Remove optional properties to test fallbacks
      element.game.seats[0].actions = [{ action: "buyIn" }];
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const slider = await getCurrencySliderRange(actionPanel);
      expect(slider).to.exist;
      // fallback: min=20 BB * 5000 cents = 100000, max=100 BB * 5000 cents = 500000
      expect(slider.min).to.equal("100000");
      expect(slider.max).to.equal("500000");

      const buyInButton = findButtonByText(actionPanel, "Buy In");
      // fallback: default=80 BB * $50 = $4,000
      expect(buyInButton.textContent).to.include("$4,000");
    });

    it("renders Check button", async () => {
      element.game = createMockGameAtFlop();
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const checkButton = findButtonByText(actionPanel, "Check");
      expect(checkButton).to.exist;
      expect(checkButton.textContent).to.include("Check");
    });

    it("renders Call button with amount", async () => {
      element.game = createMockGameWithPlayers();
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const callButton = findButtonByText(actionPanel, "Call");
      expect(callButton).to.exist;
      expect(callButton.textContent).to.include("Call");
      expect(callButton.textContent).to.include("$25"); // $25 from 2500 cents
    });

    it("renders standalone All-In alongside Call when full raise is unavailable", async () => {
      element.game = createMockGameState({
        hand: {
          phase: "turn",
          collectedPot: 300000,
          currentBet: 300000,
          actingSeat: 0,
        },
        board: { cards: ["9c", "8s", "5h", "4s"] },
        seats: [
          {
            ...mockOccupiedSeat,
            stack: 595000,
            bet: 0,
            actions: [
              { action: "call", amount: 300000 },
              { action: "allIn", amount: 595000 },
              { action: "fold" },
            ],
          },
          {
            ...mockOpponentSeat,
            stack: 797500,
            bet: 300000,
          },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
        ],
      });
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const callButton = findButtonByText(actionPanel, "Call");
      const allInButton = findButtonByText(actionPanel, "All-In");

      expect(callButton).to.exist;
      expect(callButton.textContent).to.include("$3,000");
      expect(allInButton).to.exist;
      expect(allInButton.textContent).to.include("$5,950");
    });

    it("renders Fold button", async () => {
      element.game = createMockGameWithPlayers();
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const foldButton = findButtonByText(actionPanel, "Fold");
      expect(foldButton).to.exist;
      expect(foldButton.textContent).to.include("Fold");
    });

    it('renders dedicated "Rebuy" and "Leave" decision actions', async () => {
      element.game = createMockGameState({
        hand: {
          phase: "waiting",
          collectedPot: 0,
          currentBet: 0,
          actingSeat: -1,
        },
        seats: [
          {
            ...mockOccupiedSeat,
            stack: 0,
            sittingOut: true,
            isActing: true,
            actions: [{ action: "rebuy" }, { action: "leave" }],
          },
          mockOpponentSeat,
          { ...mockEmptySeat, actions: [] },
          { ...mockEmptySeat, actions: [] },
          { ...mockEmptySeat, actions: [] },
          { ...mockEmptySeat, actions: [] },
        ],
      });
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      expect(findButtonByExactText(actionPanel, "Rebuy")).to.exist;
      expect(findButtonByExactText(actionPanel, "Leave")).to.exist;
      expect(findButtonByExactText(actionPanel, "Leave Table")).to.not.exist;
    });

    it("renders Bet slider and button", async () => {
      element.game = createMockGameAtFlop();
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const betButton = findButtonByText(actionPanel, "Bet");
      expect(betButton).to.exist;
      expect(betButton.textContent).to.include("Bet");
      expect(betButton.textContent).to.include("$"); // Now shows amount

      const slider = await getCurrencySliderRange(actionPanel);
      expect(slider).to.exist;
    });

    it("renders Raise slider and button", async () => {
      element.game = createMockGameWithPlayers();
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const raiseButton = findButtonByText(actionPanel, "Raise");
      expect(raiseButton).to.exist;
      expect(raiseButton.textContent).to.include("Raise");
    });

    it("renders All-In button when slider is at max", async () => {
      element.game = createMockGameWithPlayers();
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      actionPanel.betAmount = 100000; // Set to max ($1,000 in cents)
      await actionPanel.updateComplete;

      const allInButton = findButtonByText(actionPanel, "All-In");
      expect(allInButton).to.exist;
      expect(allInButton.textContent).to.include("All-In");
    });

    it("renders bet preset buttons with pot-based labels when pot > 0", async () => {
      element.game = createMockGameAtFlop(); // collectedPot: 20000
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      expect(findButtonByText(actionPanel, "Min")).to.exist;
      expect(findButtonByText(actionPanel, "½ Pot")).to.exist;
      expect(findButtonByExactText(actionPanel, "Pot")).to.exist;
      expect(findButtonByText(actionPanel, "Max")).to.exist;
    });

    it("renders BB-based preset labels when pot is 0", async () => {
      element.game = createMockGameState({
        hand: {
          phase: "preflop",
          collectedPot: 0,
          currentBet: 5000,
          actingSeat: 0,
        },
        seats: [
          {
            ...mockOccupiedSeat,
            actions: [
              { action: "raise", min: 10000, max: 100000, step: 2500 },
              { action: "fold" },
            ],
          },
          mockOpponentSeat,
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
        ],
      });
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      expect(findButtonByText(actionPanel, "Min")).to.exist;
      expect(findButtonByText(actionPanel, "2.5 BB")).to.exist;
      expect(findButtonByText(actionPanel, "3 BB")).to.exist;
      expect(findButtonByText(actionPanel, "Max")).to.exist;
    });

    it("disables ½ Pot and Pot presets when they exceed the player stack", async () => {
      element.game = createMockGameState({
        hand: {
          phase: "flop",
          collectedPot: 300000,
          currentBet: 0,
          actingSeat: 0,
        },
        board: { cards: ["Ah", "Kd", "Qc"] },
        seats: [
          {
            ...mockOccupiedSeat,
            bet: 0,
            actions: [
              { action: "check" },
              { action: "bet", min: 5000, max: 100000, step: 2500 },
            ],
          },
          { ...mockOpponentSeat, bet: 0 },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
        ],
      });
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      expect(findButtonByText(actionPanel, "½ Pot").disabled).to.be.true;
      expect(findButtonByExactText(actionPanel, "Pot").disabled).to.be.true;
      expect(findButtonByText(actionPanel, "Min").disabled).to.not.be.true;
      expect(findButtonByText(actionPanel, "Max").disabled).to.not.be.true;
    });

    it("renders show and muck buttons with card components", async () => {
      element.game = createMockGameState({
        hand: {
          phase: "waiting",
          collectedPot: 0,
          currentBet: 0,
          actingSeat: -1,
        },
        seats: [
          {
            ...mockOccupiedSeat,
            actions: [
              { action: "muck" },
              { action: "showCard1", cards: ["As"] },
              { action: "showCard2", cards: ["Kh"] },
              { action: "showBothCards", cards: ["As", "Kh"] },
            ],
          },
          mockOpponentSeat,
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
        ],
      });
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const showButtons = [
        ...actionPanel.querySelectorAll("button.button"),
      ].filter((btn) => btn.textContent.includes("Show"));
      expect(showButtons.length).to.equal(3);
      const muckButton = findButtonByText(actionPanel, "Muck");
      expect(muckButton).to.exist;
      expect(muckButton.classList.contains("button--success")).to.be.true;
      expect(muckButton.classList.contains("button--action")).to.be.false;
      expect(muckButton.classList.contains("button--muted")).to.be.false;

      const cards = actionPanel.querySelectorAll(".show-cards phg-card");
      expect(cards.length).to.equal(6);
      await Promise.all([...cards].map((card) => card.updateComplete));
      expect([...cards].every((card) => card.noAnimation)).to.be.true;
      expect([...cards].every((card) => card.size === "small")).to.be.true;
      expect(
        [...cards].every((card) => getComputedStyle(card).transform === "none"),
      ).to.be.true;
      expect([...cards].every((card) => card.querySelector(".card.static"))).to
        .be.true;
      expect(
        [...muckButton.querySelectorAll("phg-card")].map((card) => card.card),
      ).to.deep.equal(["??", "??"]);
    });

    it("keeps Call the clock in a game-action row separate from social actions", async () => {
      element.game = createMockGameState({
        hand: {
          phase: "flop",
          collectedPot: 10000,
          currentBet: 5000,
          actingSeat: 1,
        },
        seats: [
          {
            ...mockOccupiedSeat,
            isActing: false,
            bet: 5000,
            actions: [
              { action: "callClock" },
              { action: "emote" },
              { action: "chat" },
            ],
          },
          { ...mockOpponentSeat, isActing: true, bet: 5000 },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
        ],
      });
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const socialRow = actionPanel.querySelector(".social-action-row");
      expect(socialRow).to.exist;
      expect(socialRow.textContent).to.include("Emote");
      expect(socialRow.textContent).to.include("Chat");
      expect(socialRow.textContent).to.not.include("Call the clock");

      const callClockButton = findButtonByText(actionPanel, "Call the clock");
      expect(callClockButton).to.exist;
      const callClockIcon = callClockButton.querySelector(".button__icon svg");
      expect(callClockIcon).to.exist;
      expect(callClockIcon.childElementCount).to.equal(16);
      expect(
        [...callClockIcon.children].every(
          (child) => child.tagName.toLowerCase() === "rect",
        ),
      ).to.equal(true);
      const callClockRow = callClockButton.closest(".action-row");
      expect(callClockRow).to.exist;
      expect(callClockRow).to.not.equal(socialRow);
      expect(callClockRow.classList.contains("game-action-row")).to.equal(true);
    });

    it("keeps Start Game in a game-action row separate from social actions", async () => {
      element.game = createMockGameState({
        hand: {
          phase: "waiting",
          collectedPot: 0,
          currentBet: 0,
          actingSeat: -1,
        },
        seats: [
          {
            ...mockOccupiedSeat,
            isActing: false,
            actions: [
              { action: "start" },
              { action: "emote" },
              { action: "chat" },
            ],
          },
          mockOpponentSeat,
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
          { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
        ],
      });
      await element.updateComplete;

      const actionPanel = element.querySelector("phg-action-panel");
      await actionPanel.updateComplete;

      const startButton = findButtonByText(actionPanel, "Start Game");
      expect(startButton).to.exist;
      const startRow = startButton.closest(".action-row");
      expect(startRow).to.exist;

      const socialRow = actionPanel.querySelector(".social-action-row");
      expect(socialRow).to.exist;
      expect(startRow).to.not.equal(socialRow);
      expect(socialRow.textContent).to.include("Emote");
      expect(socialRow.textContent).to.include("Chat");
      expect(startRow.classList.contains("game-action-row")).to.equal(true);
    });
  });
});
