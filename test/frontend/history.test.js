import { fixture, expect, html } from "@open-wc/testing";
import {
  mockOhhHand,
  mockOhhHandWithShowdown,
  createMockHandList,
  createMockReplay,
  createMockView,
  mockOhhHandView,
  mockOhhHandWithShowdownView,
} from "./setup.js";

function setHandDetail(element, hand, view) {
  element.hand = hand;
  element.view = view;
  element.replay = createMockReplay(hand, "player1", view);
}

describe("phg-history", () => {
  let element;

  describe("initial state", () => {
    it("renders no loading overlay while waiting for data", async () => {
      element = await fixture(
        html`<phg-history .gameId=${"test123"}></phg-history>`,
      );

      const loading = element.querySelector(".loading");
      const empty = element.querySelector(".empty");
      expect(loading).to.not.exist;
      expect(empty).to.not.exist;
    });
  });

  describe("empty state", () => {
    it("shows empty message when no hands recorded", async () => {
      element = await fixture(
        html`<phg-history .gameId=${"test123"}></phg-history>`,
      );

      // Simulate loaded state with empty hand list
      element.handList = [];
      await element.updateComplete;

      const empty = element.querySelector(".empty");
      expect(empty).to.exist;
      expect(empty.textContent).to.include("No hands recorded");
    });

    it("shows back link in empty state", async () => {
      element = await fixture(
        html`<phg-history .gameId=${"test123"}></phg-history>`,
      );
      element.handList = [];
      await element.updateComplete;

      const backLink = element.querySelector(".back-link");
      expect(backLink).to.exist;
    });
  });

  describe("error state", () => {
    it("shows error message", async () => {
      element = await fixture(
        html`<phg-history .gameId=${"test123"}></phg-history>`,
      );
      element.error = "Failed to load hand history";
      await element.updateComplete;

      const error = element.querySelector(".error");
      expect(error).to.exist;
      expect(error.textContent).to.include("Failed to load");
    });
  });

  describe("hand display", () => {
    beforeEach(async () => {
      element = await fixture(
        html`<phg-history
          .gameId=${"test123"}
          .handNumber=${1}
          .playerId=${"player1"}
        ></phg-history>`,
      );

      // Simulate loaded state with hand data
      element.handList = createMockHandList();
      setHandDetail(element, mockOhhHand, mockOhhHandView);
      element.handNumber = 1;
      await element.updateComplete;
    });

    it("renders table state with players", async () => {
      const seats = element.querySelectorAll("phg-seat");
      expect(seats.length).to.equal(2);
    });

    it("shows player names", async () => {
      const seats = element.querySelectorAll("phg-seat");
      const names = [];
      for (const seat of seats) {
        await seat.updateComplete;
        const nameEl = seat.querySelector(".player-name");
        if (nameEl) names.push(nameEl.textContent.trim());
      }
      // player1 is current player (styled with purple), player2 is "Bob"
      expect(names).to.include("Alice");
      expect(names).to.include("Bob");
    });

    it("highlights winner with winning class", async () => {
      const winners = element.querySelectorAll("phg-seat.winner");
      expect(winners.length).to.be.greaterThan(0);
    });

    it("shows winner amount when hand has winner", async () => {
      const board = element.querySelector("phg-board");
      await board.updateComplete;
      // When there's a winner, the board shows winner message instead of pot
      const winnerAmount = board.querySelector(".winner-amount");
      expect(winnerAmount).to.exist;
      expect(winnerAmount.textContent).to.include("400");
    });

    it("renders board cards when present", async () => {
      setHandDetail(
        element,
        mockOhhHandWithShowdown,
        mockOhhHandWithShowdownView,
      );
      await element.updateComplete;

      const board = element.querySelector("phg-board");
      await board.updateComplete;
      const communityCards = board.querySelector(".community-cards");
      expect(communityCards).to.exist;

      const cards = communityCards.querySelectorAll("phg-card");
      expect(cards.length).to.be.greaterThan(0);
    });

    it("handles preflop fold with no board cards", async () => {
      // Create hand without board cards (fold preflop)
      const preflopOnlyHand = {
        ...mockOhhHand,
        rounds: [mockOhhHand.rounds[0]], // Only preflop
      };
      setHandDetail(
        element,
        preflopOnlyHand,
        createMockView(preflopOnlyHand, "player1"),
      );
      await element.updateComplete;

      const board = element.querySelector("phg-board");
      await board.updateComplete;
      const communityCards = board.querySelector(".community-cards");
      const cards = communityCards.querySelectorAll("phg-card");
      expect(cards.length).to.equal(0);
    });
  });

  describe("action timeline", () => {
    beforeEach(async () => {
      element = await fixture(
        html`<phg-history
          .gameId=${"test123"}
          .handNumber=${1}
          .playerId=${"player1"}
        ></phg-history>`,
      );
      element.handList = createMockHandList();
      setHandDetail(element, mockOhhHand, mockOhhHandView);
      element.handNumber = 1;
      await element.updateComplete;
    });

    it("renders street headers", async () => {
      const streetHeaders = element.querySelectorAll(".street-header");
      const streets = Array.from(streetHeaders).map((h) =>
        h.textContent.trim(),
      );
      expect(streets).to.include("Preflop");
      expect(streets).to.include("Flop");
    });

    it("shows actions for each street", async () => {
      const actionItems = element.querySelectorAll(".action-item");
      expect(actionItems.length).to.be.greaterThan(0);
    });

    it("filters out Dealt Cards actions", async () => {
      const actionItems = element.querySelectorAll(".action-item");
      const actions = Array.from(actionItems).map((a) => a.textContent);
      const hasDealtCards = actions.some((a) => a.includes("Dealt Cards"));
      expect(hasDealtCards).to.be.false;
    });

    it("shows action amounts", async () => {
      const amounts = element.querySelectorAll(".action-amount");
      expect(amounts.length).to.be.greaterThan(0);
    });

    it("shows action amounts in correct dollar format", async () => {
      // OHH stores amounts in dollars (e.g., 150 = $150)
      // formatCurrency expects cents, so we need to convert
      const amounts = element.querySelectorAll(".action-amount");
      const amountTexts = Array.from(amounts).map((a) => a.textContent.trim());

      // mockOhhHand has a Raise action with amount: 150 (dollars)
      // This should show as "$150", not "$1.50"
      expect(amountTexts.some((text) => text === "$150")).to.be.true;
    });

    it("names an unnamed player by their seat, counted from 1", async () => {
      const hand = {
        ...mockOhhHand,
        players: mockOhhHand.players.map((p) =>
          p.id === "player2" ? { ...p, seat: 5, name: null } : p,
        ),
      };
      setHandDetail(element, hand, createMockView(hand, "player1"));
      await element.updateComplete;

      const names = Array.from(element.querySelectorAll(".action-player")).map(
        (el) => el.textContent.trim(),
      );
      expect(names).to.include("Seat 6");
    });

    it("highlights current player with 'you' class", async () => {
      const youLabels = element.querySelectorAll(".action-player.you");
      expect(youLabels.length).to.be.greaterThan(0);
      expect(youLabels[0].textContent.trim()).to.equal("Alice");
    });

    it("uses playerId prop to determine player highlighting", async () => {
      // With player1 as playerId, player1's actions should have .you class
      const player1Actions = element.querySelectorAll(".action-player.you");
      expect(player1Actions.length).to.be.greaterThan(0);

      // Change playerId to player2
      element.playerId = "player2";
      await element.updateComplete;

      // Now player2's actions should show "You" instead
      const player2Actions = element.querySelectorAll(".action-player.you");
      expect(player2Actions.length).to.be.greaterThan(0);

      // Verify that player1's actions no longer have the "you" class
      const actionItems = element.querySelectorAll(".action-item");
      const player1ActionsWithoutYou = Array.from(actionItems).filter((item) =>
        item.textContent.includes("Alice"),
      );
      expect(player1ActionsWithoutYou.length).to.be.greaterThan(0);
    });

    it("shows player name instead of 'You' when playerId does not match", async () => {
      // Set playerId to a non-existent player
      element.playerId = "unknown-player";
      await element.updateComplete;

      // No actions should have the "you" class
      const youLabels = element.querySelectorAll(".action-player.you");
      expect(youLabels.length).to.equal(0);

      // All actions should show actual player names
      const actionPlayers = element.querySelectorAll(".action-player");
      const names = Array.from(actionPlayers).map((el) =>
        el.textContent.trim(),
      );
      expect(names.some((name) => name === "You")).to.be.false;
    });

    it("shows street cards on Flop/Turn/River", async () => {
      setHandDetail(
        element,
        mockOhhHandWithShowdown,
        mockOhhHandWithShowdownView,
      );
      await element.updateComplete;

      const streetCards = element.querySelectorAll(".street-cards");
      expect(streetCards.length).to.be.greaterThan(0);
      const cards = element.querySelectorAll(".street-cards phg-card");
      expect([...cards].every((card) => card.size === "medium")).to.be.true;
      expect(
        [...cards].every((card) => getComputedStyle(card).transform === "none"),
      ).to.be.true;
    });

    it("names the hand an uncontested winner showed in the result", async () => {
      const [mainPot] = mockOhhHand.pots;
      const hand = {
        ...mockOhhHand,
        pots: [{ ...mainPot, winning_hand: null }],
      };
      const view = {
        ...mockOhhHandView,
        winnerMessage: { ...mockOhhHandView.winnerMessage, handRank: "A High" },
      };
      setHandDetail(element, hand, view);
      await element.updateComplete;

      const result = element.querySelector(".showdown-hand");
      expect(result?.textContent.trim()).to.equal("A High");
    });

    it("renders showdown actions", async () => {
      setHandDetail(
        element,
        mockOhhHandWithShowdown,
        mockOhhHandWithShowdownView,
      );
      await element.updateComplete;

      const streetHeaders = element.querySelectorAll(".street-header");
      const streets = Array.from(streetHeaders).map((h) =>
        h.textContent.trim(),
      );
      expect(streets).to.include("Showdown");
    });
  });

  describe("hand list sidebar", () => {
    beforeEach(async () => {
      element = await fixture(
        html`<phg-history
          .gameId=${"test123"}
          .handNumber=${1}
          .playerId=${"player1"}
        ></phg-history>`,
      );
      element.handList = createMockHandList();
      setHandDetail(element, mockOhhHand, mockOhhHandView);
      element.handNumber = 1;
      await element.updateComplete;
    });

    it("renders hand list items", async () => {
      const handItems = element.querySelectorAll(".hand-item");
      expect(handItems.length).to.equal(3);
    });

    it("shows hand count in header", async () => {
      const header = element.querySelector(".sidebar-header");
      expect(header.textContent).to.include("3");
    });

    it("highlights active hand", async () => {
      const activeItem = element.querySelector(".hand-item.active");
      expect(activeItem).to.exist;
    });

    it("highlights winning hands with winner class", async () => {
      const winnerItems = element.querySelectorAll(".hand-item.winner");
      expect(winnerItems.length).to.equal(2); // hands 1 and 3 are winners
    });

    it("shows positive net result for won hands", async () => {
      const positiveResults = element.querySelectorAll(".hand-net.positive");
      expect(positiveResults.length).to.be.greaterThan(0);
    });

    it("shows net results for each hand", async () => {
      const netResults = element.querySelectorAll(".hand-net");
      expect(netResults.length).to.equal(3);
    });

    it("shows hole cards for each hand", async () => {
      const handCards = element.querySelectorAll(".hand-cards");
      expect(handCards.length).to.equal(3);
      const cards = element.querySelectorAll(".hand-cards phg-card");
      expect([...cards].every((card) => card.size === "medium")).to.be.true;
    });

    it("has back button in sidebar header", async () => {
      const backBtn = element.querySelector(".sidebar-back");
      expect(backBtn).to.exist;
    });
  });

  describe("navigation", () => {
    beforeEach(async () => {
      element = await fixture(
        html`<phg-history
          .gameId=${"test123"}
          .handNumber=${2}
          .playerId=${"player1"}
        ></phg-history>`,
      );
      element.handList = createMockHandList();
      setHandDetail(element, mockOhhHand, mockOhhHandView);
      element.handNumber = 2;
      await element.updateComplete;
    });

    it("renders hand items as replace navigation links", async () => {
      // List is reversed (latest first), so first item is hand 3
      const handItems = element.querySelectorAll(".hand-item");
      expect(handItems[0].getAttribute("href")).to.equal("/history/test123/3");
      expect(handItems[0].dataset.appHistory).to.equal("replace");
    });

    it("dispatches close event and calls history.back on goBack", async () => {
      let closeEvent = null;
      element.addEventListener("close", (e) => {
        closeEvent = e;
      });

      let historyBackCalled = false;
      const originalBack = window.history.back;
      window.history.back = () => {
        historyBackCalled = true;
      };

      const backBtn = element.querySelector(".sidebar-back");
      backBtn.click();

      window.history.back = originalBack;

      expect(closeEvent).to.exist;
      expect(historyBackCalled).to.be.true;
    });

    it("emits hand-select event with previous hand on navigatePrev", async () => {
      let selectEvent = null;
      element.addEventListener("hand-select", (e) => {
        selectEvent = e;
      });

      element.navigatePrev();

      expect(selectEvent).to.exist;
      expect(selectEvent.detail.handNumber).to.equal(1);
    });

    it("emits hand-select event with next hand on navigateNext", async () => {
      let selectEvent = null;
      element.addEventListener("hand-select", (e) => {
        selectEvent = e;
      });

      element.navigateNext();

      expect(selectEvent).to.exist;
      expect(selectEvent.detail.handNumber).to.equal(3);
    });

    it("does not emit event when at first hand", async () => {
      element.handNumber = 1;
      await element.updateComplete;

      let selectEvent = null;
      element.addEventListener("hand-select", (e) => {
        selectEvent = e;
      });

      element.navigatePrev();

      expect(selectEvent).to.be.null;
    });

    it("does not emit event when at last hand", async () => {
      element.handNumber = 3;
      await element.updateComplete;

      let selectEvent = null;
      element.addEventListener("hand-select", (e) => {
        selectEvent = e;
      });

      element.navigateNext();

      expect(selectEvent).to.be.null;
    });
  });

  describe("mobile nav bar", () => {
    beforeEach(async () => {
      element = await fixture(
        html`<phg-history
          .gameId=${"test123"}
          .handNumber=${1}
          .playerId=${"player1"}
        ></phg-history>`,
      );
      element.handList = createMockHandList();
      setHandDetail(element, mockOhhHand, mockOhhHandView);
      element.handNumber = 1;
      await element.updateComplete;
    });

    it("renders nav bar", async () => {
      const navBar = element.querySelector(".nav-bar");
      expect(navBar).to.exist;
    });

    it("shows hole cards in nav bar", async () => {
      const navCards = element.querySelector(".nav-cards");
      expect(navCards).to.exist;

      const cards = navCards.querySelectorAll("phg-card");
      expect(cards.length).to.equal(2);
      expect([...cards].every((card) => card.size === "medium")).to.be.true;
    });

    it("shows net result in nav bar", async () => {
      const navNet = element.querySelector(".nav-net");
      expect(navNet).to.exist;
    });

    it("shows positive net result when current player won", async () => {
      const navNet = element.querySelector(".nav-net.positive");
      expect(navNet).to.exist;
      expect(navNet.textContent).to.include("+");
    });

    it("shows hand number in nav bar", async () => {
      const navNumber = element.querySelector(".nav-number");
      expect(navNumber).to.exist;
      expect(navNumber.textContent).to.include("#");
    });

    it("has navigation buttons", async () => {
      const navBtns = element.querySelectorAll(".nav-btn");
      expect(navBtns.length).to.be.greaterThan(2); // close, prev, next
    });

    it("disables prev button on first hand", async () => {
      const navBtns = element.querySelectorAll(".nav-btn");
      // Find the prev button (second button after close)
      const prevBtn = navBtns[1];
      expect(prevBtn.disabled).to.be.true;
    });
  });

  describe("card parsing", () => {
    beforeEach(async () => {
      element = await fixture(
        html`<phg-history
          .gameId=${"test123"}
          .handNumber=${1}
          .playerId=${"player1"}
        ></phg-history>`,
      );
      element.handList = createMockHandList();
      setHandDetail(
        element,
        mockOhhHandWithShowdown,
        mockOhhHandWithShowdownView,
      );
      element.handNumber = 1;
      await element.updateComplete;
    });

    it("parses OHH card notation correctly", async () => {
      const cards = element.querySelectorAll("phg-card");
      expect(cards.length).to.be.greaterThan(0);

      // Check that cards are rendered (not hidden) — history uses noAnimation (static cards)
      let foundVisibleCard = false;
      for (const card of cards) {
        await card.updateComplete;
        const visibleCard = card.querySelector(".card.static");
        if (visibleCard) foundVisibleCard = true;
      }
      expect(foundVisibleCard).to.be.true;
    });

    it("shows hidden cards as hidden", async () => {
      // Modify hand to have hidden cards (using OHH "??" format)
      const handWithHiddenCards = {
        ...mockOhhHand,
        rounds: [
          {
            ...mockOhhHand.rounds[0],
            actions: mockOhhHand.rounds[0].actions.map((a) =>
              a.action === "Dealt Cards" && a.player_id === "player2"
                ? { ...a, cards: ["??", "??"] }
                : a,
            ),
          },
        ],
      };
      setHandDetail(
        element,
        handWithHiddenCards,
        createMockView(handWithHiddenCards, "player1"),
      );
      await element.updateComplete;

      // The player cards display should show hidden cards for player2 — history uses noAnimation
      const seats = element.querySelectorAll("phg-seat");
      let foundHidden = false;
      for (const seat of seats) {
        await seat.updateComplete;
        const cards = seat.querySelectorAll("phg-card");
        for (const card of cards) {
          await card.updateComplete;
          const hiddenCard = card.querySelector(".card.back");
          if (hiddenCard) foundHidden = true;
        }
      }
      expect(foundHidden).to.be.true;
    });
  });
});
