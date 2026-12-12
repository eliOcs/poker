import { fixture, expect, html } from "@open-wc/testing";
import "../../src/frontend/hand-rankings-panel.js";

/** @param {Element} panel @param {string} name */
function row(panel, name) {
  return /** @type {HTMLElement} */ (
    [...panel.querySelectorAll("li")].find(
      (li) => li.querySelector(".hand-name")?.textContent === name,
    )
  );
}

/** @param {HTMLElement} li */
function shownCards(li) {
  return [...li.querySelectorAll(".card")].map((card) =>
    [
      card.textContent?.replace(/\s+/g, ""),
      card.classList.contains("undealt") ? "undealt" : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
}

const ODDS = {
  flush: {
    probability: 0.3488,
    example: [
      { kind: "dealt", card: "As" },
      { kind: "dealt", card: "Ks" },
      { kind: "dealt", card: "Qs" },
      { kind: "dealt", card: "2s" },
      { kind: "suit", suit: "s" },
    ],
  },
  "royal flush": {
    probability: 0.0009,
    example: [
      { kind: "dealt", card: "As" },
      { kind: "dealt", card: "Ks" },
      { kind: "dealt", card: "Qs" },
      { kind: "needed", card: "Js" },
      { kind: "needed", card: "Ts" },
    ],
  },
  straight: {
    probability: 0.0083,
    example: [
      { kind: "dealt", card: "As" },
      { kind: "dealt", card: "Ks" },
      { kind: "dealt", card: "Qs" },
      { kind: "rank", rank: "J" },
      { kind: "rank", rank: "T" },
    ],
  },
  "high card": {
    probability: 0.642,
    example: [
      { kind: "dealt", card: "As" },
      { kind: "dealt", card: "Ks" },
      { kind: "dealt", card: "Qs" },
      { kind: "dealt", card: "7d" },
      { kind: "any" },
    ],
  },
};

describe("phg-hand-rankings-panel", () => {
  it("shows generic examples without percentages outside learning", async () => {
    const panel = await fixture(
      html`<phg-hand-rankings-panel></phg-hand-rankings-panel>`,
    );

    expect(panel.querySelectorAll(".hand-probability")).to.have.length(0);
    expect(panel.querySelector(".pot-odds")).to.equal(null);
    expect(shownCards(row(panel, "Flush"))).to.deep.equal([
      "Q♣",
      "8♣",
      "6♣",
      "4♣",
      "3♣",
    ]);
  });

  it("shows each hand made from the player's cards, outlining the cards to come", async () => {
    const panel = await fixture(
      html`<phg-hand-rankings-panel .odds=${ODDS}></phg-hand-rankings-panel>`,
    );

    expect(shownCards(row(panel, "Flush"))).to.deep.equal([
      "A♠",
      "K♠",
      "Q♠",
      "2♠",
      "*♠ undealt",
    ]);
    expect(shownCards(row(panel, "Royal Flush")).slice(3)).to.deep.equal([
      "J♠ undealt",
      "10♠ undealt",
    ]);
    expect(shownCards(row(panel, "Straight")).slice(3)).to.deep.equal([
      "J* undealt",
      "10* undealt",
    ]);
    expect(shownCards(row(panel, "High Card"))[4]).to.equal("* undealt");
  });

  it("gives each hand's chance at the river and dims the impossible ones", async () => {
    const panel = await fixture(
      html`<phg-hand-rankings-panel .odds=${ODDS}></phg-hand-rankings-panel>`,
    );

    /** @param {string} name */
    const probability = (name) =>
      row(panel, name).querySelector(".hand-probability")?.textContent;
    expect(probability("Flush")).to.equal("34.9%");
    expect(probability("Royal Flush")).to.equal("<0.1%");
    expect(probability("Full House")).to.equal("0%");
    expect(row(panel, "Full House").classList.contains("impossible")).to.be
      .true;
    expect(row(panel, "Flush").classList.contains("impossible")).to.be.false;
  });

  it("shows the price of a call and the equity it needs to break even", async () => {
    const panel = await fixture(
      html`<phg-hand-rankings-panel
        .potOdds=${{ call: 1000, pot: 1700 }}
        .displayBigBlind=${100}
      ></phg-hand-rankings-panel>`,
    );

    expect(
      panel.querySelector(".pot-odds")?.textContent?.replace(/\s+/g, " "),
    ).to.contain(
      "Call 10 BB to win 17 BB 10 BB ÷ (17 BB + 10 BB) = 37% to break even",
    );
  });
});
