import { fixture, expect, html } from "@open-wc/testing";
import { createMockGameAtFlop, mockOpponentSeat } from "./setup.js";

function findButtonByExactText(root, text) {
  return [...root.querySelectorAll("button.button")].find(
    (button) => button.textContent.trim().replace(/\s+/g, " ") === text,
  );
}

describe("pot bet presets", () => {
  let element;
  beforeEach(async () => {
    element = await fixture(html`<phg-game game-id="test123"></phg-game>`);
  });
  it("displays live amounts in BB while sending bets in cents", async () => {
    const game = createMockGameAtFlop();
    game.blinds = { small: 250, big: 500 };
    game.seats[0].stack = 50000;
    // The server's step at these blinds: the 50 chip, the largest dividing both
    game.seats[0].actions = game.seats[0].actions.map((action) =>
      action.action === "bet" ? { ...action, step: 50 } : action,
    );
    game.seats[1].bet = 1250;
    element.game = game;
    element.user = {
      settings: { volume: 0, vibration: false, amountDisplay: "bb" },
    };
    await element.updateComplete;
    const panel = element.querySelector("phg-action-panel");
    await panel.updateComplete;
    expect(
      element.querySelector(".current-player .stack").textContent,
    ).to.include("100 BB");
    expect(element.querySelector(".bet-indicator").textContent).to.include(
      "2.5 BB",
    );
    expect(element.querySelector(".pot").textContent).to.include("40 BB");
    expect(element.querySelector(".info-blinds").textContent).to.equal(
      "$2.50/$5",
    );
    const amount = panel.querySelector('input[type="number"]');
    expect(Number(amount.value)).to.equal(10);
    amount.value = "12.5";
    amount.dispatchEvent(new Event("input", { bubbles: true }));
    await panel.updateComplete;
    let sent;
    element.addEventListener("game-action", (event) => {
      sent = event.detail;
    });
    findButtonByExactText(panel, "Bet 12.5 BB").click();
    expect(sent).to.deep.equal({ action: "bet", amount: 6250 });
    element.user = {
      ...element.user,
      settings: { ...element.user.settings, amountDisplay: "default" },
    };
    await element.updateComplete;
    await panel.updateComplete;
    expect(Number(amount.value)).to.equal(62.5);
    expect(panel.betAmount).to.equal(6250);
  });
  it("clicking 1/2 sets betAmount to half the pot", async () => {
    element.game = createMockGameAtFlop(); // collectedPot: 20000
    await element.updateComplete;

    const actionPanel = element.querySelector("phg-action-panel");
    await actionPanel.updateComplete;

    findButtonByExactText(actionPanel, "1/2").click();
    await actionPanel.updateComplete;

    expect(actionPanel.betAmount).to.equal(10000);
  });

  it("clicking Pot sets betAmount to the full pot", async () => {
    element.game = createMockGameAtFlop(); // collectedPot: 20000
    await element.updateComplete;

    const actionPanel = element.querySelector("phg-action-panel");
    await actionPanel.updateComplete;

    findButtonByExactText(actionPanel, "Pot").click();
    await actionPanel.updateComplete;

    expect(actionPanel.betAmount).to.equal(20000);
  });

  for (const { label, amount } of [
    { label: "1/3", amount: 24350 },
    { label: "1/2", amount: 31500 },
    { label: "Pot", amount: 53000 },
  ]) {
    it(`sizes ${label} raises using all bets and the outstanding call`, async () => {
      const game = createMockGameAtFlop();
      game.hand.currentBet = 10000;
      game.hand.totalPot = 38000;
      game.seats[0].bet = 5000;
      game.seats[0].actions = [
        { action: "fold" },
        { action: "call", amount: 5000 },
        { action: "raise", min: 15000, max: 105000, step: 50 },
      ];
      game.seats[1].bet = 10000;
      // Folded chips still belong to the pot.
      game.seats[2] = { ...mockOpponentSeat, bet: 3000, folded: true };
      element.game = game;
      await element.updateComplete;
      const panel = element.querySelector("phg-action-panel");
      await panel.updateComplete;

      findButtonByExactText(panel, label).click();
      await panel.updateComplete;
      expect(panel.betAmount).to.equal(amount);

      let sent;
      element.addEventListener("game-action", (event) => {
        sent = event.detail;
      });
      [...panel.querySelectorAll("button")]
        .find((button) => button.textContent.includes("Raise to"))
        .click();
      expect(sent).to.deep.equal({ action: "raise", amount });
    });
  }

  it("does not count bets twice while they are being collected", async () => {
    const game = createMockGameAtFlop();
    game.hand.collectedPot = 20000;
    game.hand.totalPot = 30000;
    game.hand.collectingBets = true;
    game.seats[0].bet = 5000;
    game.seats[1].bet = 5000;
    element.game = game;
    await element.updateComplete;
    const panel = element.querySelector("phg-action-panel");
    await panel.updateComplete;

    findButtonByExactText(panel, "Pot").click();
    await panel.updateComplete;
    expect(panel.betAmount).to.equal(30000);
  });

  it("keeps BB presets preflop when antes have been collected", async () => {
    const game = createMockGameAtFlop();
    game.hand.phase = "preflop";
    element.game = game;
    await element.updateComplete;
    const panel = element.querySelector("phg-action-panel");
    await panel.updateComplete;
    expect(findButtonByExactText(panel, "2.5 BB")).to.exist;
    expect(findButtonByExactText(panel, "Pot")).not.to.exist;
  });

  it("uses pot presets when facing a preflop raise", async () => {
    const game = createMockGameAtFlop();
    game.blinds = { small: 250, big: 500 };
    game.hand.phase = "preflop";
    game.hand.currentBet = 10000;
    game.hand.collectedPot = 0;
    game.hand.totalPot = 15000;
    game.seats[0].bet = 5000;
    game.seats[0].actions = [
      { action: "fold" },
      { action: "call", amount: 5000 },
      { action: "raise", min: 15000, max: 100000, step: 50 },
    ];
    game.seats[1].bet = 10000;
    element.game = game;
    await element.updateComplete;
    const panel = element.querySelector("phg-action-panel");
    await panel.updateComplete;
    expect(findButtonByExactText(panel, "2.5 BB")).not.to.exist;
    findButtonByExactText(panel, "1/2").click();
    await panel.updateComplete;
    expect(panel.betAmount).to.equal(20000);
    findButtonByExactText(panel, "Pot").click();
    await panel.updateComplete;
    expect(panel.betAmount).to.equal(30000);
    findButtonByExactText(panel, "+").click();
    await panel.updateComplete;
    expect(panel.betAmount).to.equal(30050);
    findButtonByExactText(panel, "-").click();
    await panel.updateComplete;
    expect(panel.betAmount).to.equal(30000);
  });
});
