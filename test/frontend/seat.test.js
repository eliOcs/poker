import { fixture, expect, html, oneEvent } from "@open-wc/testing";
import { sendKeys } from "@web/test-runner-commands";
import {
  MockWebSocket,
  createMockGameState,
  createMockGameWithPlayers,
  createMockTournamentGameState,
  mockOccupiedSeat,
  mockFoldedSeat,
  mockAllInSeat,
  mockEmptySeat,
  mockOpponentSeat,
  mockOccupiedSeatWithName,
} from "./setup.js";

describe("phg-seat", () => {
  let element;

  beforeEach(async () => {
    element = await fixture(html`<phg-game game-id="test123"></phg-game>`);
  });

  afterEach(() => {
    globalThis.WebSocket = MockWebSocket;
  });

  it("does not offer seat selection on empty seats", async () => {
    element.game = createMockGameState();
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    expect(seats.length).to.equal(6);

    let emptyCount = 0;
    let sitButtonCount = 0;
    for (const seat of seats) {
      await seat.updateComplete;
      if (seat.classList.contains("empty")) emptyCount++;
      const sitBtn = seat.querySelector("button.button");
      if (sitBtn && sitBtn.textContent.trim() === "Sit") sitButtonCount++;
    }
    expect(emptyCount).to.equal(6);
    expect(sitButtonCount).to.equal(0);
  });

  it("displays 'Seat N' fallback when player has no name", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    let foundOccupied = false;
    for (const seat of seats) {
      await seat.updateComplete;
      if (!seat.classList.contains("empty")) {
        foundOccupied = true;
        const playerName = seat.querySelector(".player-name");
        expect(playerName.textContent).to.include("Seat 1");

        const stack = seat.querySelector(".stack");
        expect(stack.textContent).to.include("$1,000");
        break;
      }
    }
    expect(foundOccupied).to.be.true;
  });

  it("opens the shared settings modal from the current player's panel", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seat = element.querySelector("phg-seat.current-player");
    await seat.updateComplete;
    const eventPromise = oneEvent(element, "open-settings");
    seat.querySelector('button[aria-label="Open settings"]').click();

    const event = await eventPromise;
    expect(event.type).to.equal("open-settings");
  });

  it("opens settings from the keyboard on the current player's panel", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seat = element.querySelector("phg-seat.current-player");
    await seat.updateComplete;
    const eventPromise = oneEvent(seat, "seat-settings");

    seat.querySelector('button[aria-label="Open settings"]').focus();
    await sendKeys({ press: "Enter" });

    const event = await eventPromise;
    expect(event.type).to.equal("seat-settings");
  });

  it("does not open settings from the current player's cards", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seat = element.querySelector("phg-seat.current-player");
    await seat.updateComplete;
    let settingsRequested = false;
    seat.addEventListener("seat-settings", () => {
      settingsRequested = true;
    });

    const cards = seat.querySelectorAll(".hole-cards phg-card");
    expect(cards.length).to.be.greaterThan(0);
    for (const card of cards) card.click();
    seat.click();

    expect(settingsRequested).to.be.false;
  });

  it("displays 'Seat N' fallback for opponents with no name", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    let foundOpponent = false;
    for (const seat of seats) {
      await seat.updateComplete;
      if (
        !seat.classList.contains("empty") &&
        !seat.classList.contains("current-player")
      ) {
        foundOpponent = true;
        const playerName = seat.querySelector(".player-name");
        expect(playerName.textContent).to.include("Seat 2");
        break;
      }
    }
    expect(foundOpponent).to.be.true;
  });

  it("displays player name when set", async () => {
    element.game = createMockGameState({
      seats: [
        { ...mockOccupiedSeatWithName, isCurrentPlayer: false },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[0].updateComplete;
    const playerName = seats[0].querySelector(".player-name");
    expect(playerName.textContent).to.include("Alice");
  });

  it("displays bet indicator on table for players with bets", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    let betIndicator = null;
    for (const seat of seats) {
      await seat.updateComplete;
      betIndicator = seat.querySelector(".bet-indicator");
      if (betIndicator) break;
    }
    expect(betIndicator).to.exist;
    expect(betIndicator.textContent).to.include("$50"); // $50 from 5000 cents
  });

  it("shows dealer button at correct position", async () => {
    element.game = createMockGameState({
      button: 0,
      seats: [
        mockOccupiedSeat,
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[0].updateComplete;
    const dealerButton = seats[0].querySelector(".dealer-button");
    expect(dealerButton).to.exist;
    expect(dealerButton.textContent.trim()).to.equal("D");
  });

  it("renders pixel clock icon with remaining seconds when clock is active", async () => {
    element.game = createMockGameState({
      hand: {
        phase: "preflop",
        pots: [7500],
        currentBet: 5000,
        actingSeat: 0,
        clockRemaining: 45,
      },
      seats: [
        { ...mockOccupiedSeat, isActing: true },
        { ...mockOpponentSeat, isActing: false },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[0].updateComplete;
    const clock = seats[0].querySelector(".clock-countdown");
    expect(clock).to.exist;
    expect(clock.textContent).to.include("45s");
    expect(clock.querySelector("svg")).to.exist;
  });

  it("renders hole cards for current player", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    let foundCurrentPlayer = false;
    for (const seat of seats) {
      await seat.updateComplete;
      if (seat.classList.contains("current-player")) {
        foundCurrentPlayer = true;
        const cardElements = seat.querySelectorAll("phg-card");
        expect([...cardElements].every((card) => card.size === "large")).to.be
          .true;
        let visibleCount = 0;
        for (const cardEl of cardElements) {
          const visibleCard = cardEl.querySelector(".card-wrapper.flipped");
          if (visibleCard) visibleCount++;
        }
        expect(visibleCount).to.equal(2);
        break;
      }
    }
    expect(foundCurrentPlayer).to.be.true;
  });

  it("renders hidden cards for opponents", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    for (const seat of seats) {
      await seat.updateComplete;
      if (
        !seat.classList.contains("empty") &&
        !seat.classList.contains("current-player")
      ) {
        const cardElements = seat.querySelectorAll("phg-card");
        let hiddenCount = 0;
        for (const cardEl of cardElements) {
          const hiddenCard = cardEl.querySelector(
            ".card-wrapper:not(.flipped)",
          );
          if (hiddenCard) hiddenCount++;
        }
        expect(hiddenCount).to.equal(2);
      }
    }
  });

  it("does not raise cards for opponent with hidden cards", async () => {
    element.game = createMockGameState({
      seats: [
        mockOccupiedSeat,
        { ...mockOpponentSeat, cards: ["??", "??"] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[1].updateComplete;
    const holeCards = seats[1].querySelector(".hole-cards");
    expect(holeCards.classList.contains("revealed")).to.be.false;
  });

  it("raises cards when opponent shows first card only", async () => {
    element.game = createMockGameState({
      seats: [
        mockOccupiedSeat,
        { ...mockOpponentSeat, cards: ["As", "??"] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[1].updateComplete;
    const holeCards = seats[1].querySelector(".hole-cards");
    expect(holeCards.classList.contains("revealed")).to.be.true;
  });

  it("raises cards when opponent shows second card only", async () => {
    element.game = createMockGameState({
      seats: [
        mockOccupiedSeat,
        { ...mockOpponentSeat, cards: ["??", "Kh"] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[1].updateComplete;
    const holeCards = seats[1].querySelector(".hole-cards");
    expect(holeCards.classList.contains("revealed")).to.be.true;
  });

  it("applies .folded class when seat.folded is true", async () => {
    element.game = createMockGameState({
      seats: [
        mockFoldedSeat,
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[0].updateComplete;
    expect(seats[0].classList.contains("folded")).to.be.true;
  });

  it("applies .acting class when seat.isActing is true", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    let foundActing = false;
    for (const seat of seats) {
      await seat.updateComplete;
      if (seat.classList.contains("acting")) {
        foundActing = true;
        break;
      }
    }
    expect(foundActing).to.be.true;
  });

  it("highlights every concurrently acting seat", async () => {
    element.game = createMockGameState({
      seats: [
        { ...mockOccupiedSeat, isActing: true },
        { ...mockOpponentSeat, isActing: true },
        { ...mockEmptySeat, actions: [] },
        { ...mockEmptySeat, actions: [] },
        { ...mockEmptySeat, actions: [] },
        { ...mockEmptySeat, actions: [] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await Promise.all([...seats].map((seat) => seat.updateComplete));

    expect(
      [...seats].filter((seat) => seat.classList.contains("acting")),
    ).to.have.length(2);
  });

  it("applies .all-in class when seat.allIn is true", async () => {
    element.game = createMockGameState({
      seats: [
        mockAllInSeat,
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[0].updateComplete;
    expect(seats[0].classList.contains("all-in")).to.be.true;
  });

  it("applies .current-player class for own seat", async () => {
    element.game = createMockGameWithPlayers();
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    let foundCurrentPlayer = false;
    for (const seat of seats) {
      await seat.updateComplete;
      if (seat.classList.contains("current-player")) {
        foundCurrentPlayer = true;
        break;
      }
    }
    expect(foundCurrentPlayer).to.be.true;
  });

  it("calls send() when Sit button clicked", async () => {
    element.game = createMockGameState();
    await element.updateComplete;

    let sentMessage = null;
    element.addEventListener("game-action", (e) => {
      sentMessage = e.detail;
    });

    const panel = element.querySelector("phg-action-panel");
    await panel.updateComplete;
    const sitButton = panel.querySelector("button.button");
    sitButton.click();

    expect(sentMessage).to.exist;
    expect(sentMessage.action).to.equal("sit");
    expect(sentMessage).to.deep.equal({ action: "sit" });
  });

  it('shows "Sit" without buy-in in the cash game action panel', async () => {
    element.game = createMockGameState();
    await element.updateComplete;

    const panel = element.querySelector("phg-action-panel");
    await panel.updateComplete;
    const sitBtn = panel.querySelector("button.button");
    expect(sitBtn).to.exist;
    expect(sitBtn.textContent.trim()).to.equal("Sit");
  });

  it('shows "Sit $5" with buy-in in the tournament action panel', async () => {
    element.game = createMockTournamentGameState();
    await element.updateComplete;

    const panel = element.querySelector("phg-action-panel");
    await panel.updateComplete;
    const sitBtn = panel.querySelector("button.button");
    expect(sitBtn).to.exist;
    expect(sitBtn.textContent.trim()).to.equal("Sit $5");
  });

  it("displays lastAction when set (check, call, bet, raise)", async () => {
    element.game = createMockGameState({
      seats: [
        { ...mockOccupiedSeat, lastAction: "check" },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[0].updateComplete;
    const lastAction = seats[0].querySelector(".last-action");
    expect(lastAction).to.exist;
    expect(lastAction.textContent.toLowerCase()).to.include("check");
  });

  it("does not display lastAction when folded", async () => {
    element.game = createMockGameState({
      seats: [
        { ...mockFoldedSeat, lastAction: "fold" },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[0].updateComplete;
    const lastAction = seats[0].querySelector(".last-action");
    expect(lastAction).to.not.exist;
    // But FOLDED status label should still show
    const statusLabel = seats[0].querySelector(".status-label");
    expect(statusLabel.textContent).to.include("FOLDED");
  });

  it("does not display lastAction when all-in", async () => {
    element.game = createMockGameState({
      seats: [
        { ...mockAllInSeat, lastAction: "all-in" },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seats = element.querySelectorAll("phg-seat");
    await seats[0].updateComplete;
    const lastAction = seats[0].querySelector(".last-action");
    expect(lastAction).to.not.exist;
    // But ALL-IN status label should still show
    const statusLabel = seats[0].querySelector(".status-label");
    expect(statusLabel.textContent).to.include("ALL-IN");
  });

  it("shows ALL-IN in place of an all-in seat's empty stack", async () => {
    element.game = createMockGameState({
      seats: [
        { ...mockAllInSeat, isCurrentPlayer: false, handRank: "Pair of As" },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seat = element.querySelector("phg-seat");
    await seat.updateComplete;
    expect(seat.querySelector(".stack")).to.not.exist;
    expect(seat.querySelector(".status-label").textContent).to.equal("ALL-IN");
    expect(seat.querySelector(".hand-rank").textContent).to.equal("Pair of As");
  });

  it("shows a revealed hand rank in place of a status", async () => {
    element.game = createMockGameState({
      seats: [
        {
          ...mockOpponentSeat,
          disconnected: true,
          cards: ["As", "Ad"],
          handRank: "Pair of As",
        },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
        { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
      ],
    });
    await element.updateComplete;

    const seat = element.querySelector("phg-seat");
    await seat.updateComplete;
    expect(seat.querySelector(".status-label")).to.not.exist;
    expect(seat.querySelector(".hand-rank").textContent).to.equal("Pair of As");
  });
});
