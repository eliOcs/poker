import { fixture, expect, html } from "@open-wc/testing";
import {
  createMockHandList,
  createMockReplay,
  createMockView,
  mockOhhHandWithShowdown,
} from "./setup.js";

/**
 * @param {object[]} pots
 */
async function renderResult(pots) {
  const hand = {
    ...mockOhhHandWithShowdown,
    players: [
      ...mockOhhHandWithShowdown.players,
      { id: "player3", seat: 0, name: "Carol", starting_stack: 50000 },
    ],
    pots,
  };
  const view = createMockView(hand, "player1");
  const element = await fixture(
    html`<phg-history
      .gameId=${"test123"}
      .handNumber=${2}
      .playerId=${"player1"}
    ></phg-history>`,
  );
  element.handList = createMockHandList();
  element.hand = hand;
  element.view = view;
  element.replay = createMockReplay(hand, "player1", view);
  await element.updateComplete;
  return [...element.querySelectorAll(".pot-result")].map((pot) =>
    pot.textContent.replace(/\s+/g, " ").trim(),
  );
}

/**
 * @param {number} amount
 * @param {string|null} winningHand
 * @param {...string} winners
 */
function pot(amount, winningHand, ...winners) {
  return {
    number: 0,
    amount,
    winning_hand: winningHand,
    winning_cards: null,
    player_wins: winners.map((player_id) => ({
      player_id,
      win_amount: amount / winners.length,
      contributed_rake: 0,
    })),
  };
}

describe("phg-history result", () => {
  it("names the winner of the main pot and of each side pot", async () => {
    const results = await renderResult([
      pot(30000, "Three of a Kind, Queens", "player3"),
      pot(20000, "Pair of Aces", "player1", "player2"),
      pot(5000, "Pair of Aces", "player1"),
    ]);

    expect(results).to.deep.equal([
      "Main pot Carol won $300 Three of a Kind, Queens",
      "Side pot 1 Alice won $100 Bob won $100 Pair of Aces",
      "Side pot 2 Alice won $50 Pair of Aces",
    ]);
  });

  it("gives back a bet nobody called instead of counting it as won", async () => {
    const results = await renderResult([
      pot(30000, "Three of a Kind, Queens", "player3"),
      pot(20000, "Pair of Aces", "player1"),
      pot(7000, null, "player1"),
    ]);

    expect(results).to.deep.equal([
      "Main pot Carol won $300 Three of a Kind, Queens",
      "Side pot Alice won $200 Pair of Aces",
      "Uncalled $70 returned to Alice",
    ]);
  });

  it("labels no pot when only one was contested", async () => {
    const results = await renderResult([
      pot(30000, "Three of a Kind, Queens", "player3"),
      pot(7000, null, "player3"),
    ]);

    expect(results).to.deep.equal([
      "Carol won $300 Three of a Kind, Queens",
      "Uncalled $70 returned to Carol",
    ]);
  });
});
