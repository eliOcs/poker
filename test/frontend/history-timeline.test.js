import { fixture, expect, html } from "@open-wc/testing";
import {
  coveredAllInHand,
  createMockHandList,
  handResponse,
  sidePotHand,
} from "./setup.js";

/** @param {object} ohhHand */
async function renderResult(ohhHand) {
  const { hand, view, replay } = handResponse(ohhHand);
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
  element.replay = replay;
  await element.updateComplete;
  return [...element.querySelectorAll(".pot-result")].map((pot) =>
    pot.textContent.replace(/\s+/g, " ").trim(),
  );
}

describe("phg-history result", () => {
  it("names the winner of each pot and gives back a bet nobody called", async () => {
    expect(await renderResult(sidePotHand)).to.deep.equal([
      "Main pot Carol won $30 Three Qs Q ♠ Q ♥ Q ♦ J ♣ 8 ♥",
      "Side pot Alice won $60 Pair of As A ♥ A ♦ Q ♦ J ♣ 8 ♥",
      "Uncalled $60 returned to Bob",
    ]);
  });

  it("labels no pot when only one was contested", async () => {
    expect(await renderResult(coveredAllInHand)).to.deep.equal([
      "Alice won $600 Pair of As A ♥ A ♦ Q ♦ J ♣ 8 ♥",
      "Uncalled $700 returned to Bob",
    ]);
  });
});
