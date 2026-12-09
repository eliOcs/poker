import { fixture, expect, html } from "@open-wc/testing";
import { createMockGameAtFlop } from "./setup.js";

/** @param {Element} chip */
const topLeft = (chip) => {
  const { left, top } = chip.getBoundingClientRect();
  return [Math.round(left), Math.round(top)];
};

/**
 * @param {Element} root
 * @param {string} text
 */
const outermostShowing = (root, text) =>
  [...root.querySelectorAll("*")].find(
    (node) => node.textContent.replace(/\s+/g, " ").trim() === text,
  );

describe("phg-game collecting bets", () => {
  it("slides each bet from its seat to the pot, then removes the moving chips", async () => {
    const element = await fixture(html`<phg-game game-id="t1"></phg-game>`);
    const betting = createMockGameAtFlop();
    betting.seats[0].bet = 5000;
    betting.seats[1].bet = 5000;
    betting.hand.totalPot = 30000;
    element.game = betting;
    await element.updateComplete;
    await Promise.all(
      [...element.querySelectorAll("phg-seat, phg-board")].map(
        (child) => child.updateComplete,
      ),
    );
    const bets = [0, 1].map((seat) =>
      topLeft(
        outermostShowing(
          element.querySelector(`phg-seat[data-seat="${seat}"]`),
          "$50",
        ),
      ),
    );
    const pot = outermostShowing(
      element.querySelector("phg-board"),
      "$200",
    ).getBoundingClientRect();
    const potCenter = [
      Math.round(pot.left + pot.width / 2),
      Math.round(pot.top + pot.height / 2),
    ];

    element.game = {
      ...betting,
      hand: { ...betting.hand, collectingBets: true },
    };
    await element.updateComplete;

    const moving = [...element.querySelectorAll("#container > phg-chips")];
    const slides = moving.map((chip) => chip.getAnimations()[0]);
    for (const slide of slides) slide.pause();
    expect(moving.map((chip) => chip.amount)).to.deep.equal([5000, 5000]);
    expect(moving.map(topLeft)).to.deep.equal(bets);

    for (const slide of slides) {
      slide.currentTime = slide.effect.getComputedTiming().duration - 1;
    }
    for (const [index, chip] of moving.entries()) {
      const [left, top] = topLeft(chip);
      expect(left, `chip ${index} left`).to.be.closeTo(potCenter[0], 2);
      expect(top, `chip ${index} top`).to.be.closeTo(potCenter[1], 2);
    }

    // Background test pages do not dispatch animation events.
    for (const slide of slides) {
      slide.finish();
      slide.dispatchEvent(new AnimationPlaybackEvent("finish"));
    }

    expect(element.querySelectorAll("#container > phg-chips")).to.have.length(
      0,
    );
  });
});
