import { fixture, expect, html } from "@open-wc/testing";
import { sendKeys } from "@web/test-runner-commands";
import {
  createMockHandList,
  createMockReplay,
  mockOhhHand,
  mockOhhHandView,
} from "./setup.js";

/** @param {object} [handList] */
function renderHand(handList = createMockHandList()) {
  return fixture(html`
    <phg-history
      .gameId=${"test123"}
      .handNumber=${2}
      .playerId=${"player1"}
      .handList=${handList}
      .hand=${mockOhhHand}
      .view=${mockOhhHandView}
      .replay=${createMockReplay(mockOhhHand, "player1", mockOhhHandView)}
    ></phg-history>
  `);
}

/** @param {Element} target @param {number} startX @param {number} endX */
function swipe(target, startX, endX) {
  for (const [type, clientX] of [
    ["touchstart", startX],
    ["touchend", endX],
  ]) {
    const touch = new Touch({ identifier: 1, target, clientX });
    target.dispatchEvent(
      new TouchEvent(type, {
        bubbles: true,
        composed: true,
        touches: type === "touchstart" ? [touch] : [],
        changedTouches: [touch],
      }),
    );
  }
}

/** @param {Element} element */
function recordHandSelections(element) {
  const selected = [];
  element.addEventListener("hand-select", (event) =>
    selected.push(event.detail.handNumber),
  );
  return selected;
}

/** @param {Element} element */
function recordGoingBack(element) {
  const calls = [];
  const originalBack = window.history.back;
  window.history.back = () => calls.push("history.back");
  element.addEventListener("close", () => calls.push("close"));
  return {
    calls,
    restore: () => {
      window.history.back = originalBack;
    },
  };
}

describe("phg-history gestures", () => {
  for (const [direction, startX, endX, handNumber] of [
    ["left", 300, 200, 3],
    ["right", 200, 300, 1],
  ]) {
    it(`swiping ${direction} opens hand ${handNumber}`, async () => {
      const element = await renderHand();
      const selected = recordHandSelections(element);

      swipe(element, startX, endX);

      expect(selected).to.deep.equal([handNumber]);
    });
  }

  for (const [gesture, findTarget, endX] of [
    ["a short swipe", (element) => element, 250],
    [
      "a swipe on the timeline's resize handle",
      (element) =>
        element.querySelector(
          '[role="separator"][aria-label="Resize action history"]',
        ),
      100,
    ],
  ]) {
    it(`stays on the hand after ${gesture}`, async () => {
      const element = await renderHand();
      const selected = recordHandSelections(element);

      swipe(findTarget(element), 300, endX);

      expect(selected).to.deep.equal([]);
    });
  }

  it("opens the next hand with the right arrow key", async () => {
    const element = await renderHand();
    const selected = recordHandSelections(element);

    await sendKeys({ press: "ArrowRight" });

    expect(selected).to.deep.equal([3]);
  });

  it("goes back on Escape", async () => {
    const element = await renderHand();
    const back = recordGoingBack(element);
    try {
      await sendKeys({ press: "Escape" });

      expect(back.calls).to.have.members(["close", "history.back"]);
    } finally {
      back.restore();
    }
  });

  for (const [state, setUp] of [
    ["has no hands", (element) => (element.handList = [])],
    ["failed to load", (element) => (element.error = "Failed to load")],
  ]) {
    it(`goes back from its link when the history ${state}`, async () => {
      const element = await fixture(
        html`<phg-history .gameId=${"test123"}></phg-history>`,
      );
      setUp(element);
      await element.updateComplete;
      const back = recordGoingBack(element);
      try {
        const link = [...element.querySelectorAll("a")].find(
          (anchor) => anchor.textContent.trim() === "Back to game",
        );
        link.click();

        expect(back.calls).to.have.members(["close", "history.back"]);
      } finally {
        back.restore();
      }
    });
  }

  it("shows the winner's cards and the pot of a hand the player watched", async () => {
    const handList = createMockHandList().map((summary) => ({
      ...summary,
      hole_cards: ["??", "??"],
      was_dealt: false,
      net_result: 0,
    }));
    const element = await renderHand(handList);
    const cardsIn = (root) =>
      [...root.querySelectorAll("phg-card")].map((card) => card.card);
    const listedHands = [...element.querySelectorAll("a")].filter((link) =>
      link.textContent.trim().startsWith("#"),
    );

    const navInfo = element.querySelector(".nav-info");
    expect(cardsIn(navInfo)).to.deep.equal(["Qc", "Jc"]);
    expect(
      navInfo.textContent.replace(/\s+/g, " ").trim().split(" ").at(-1),
    ).to.equal("$150");
    expect(
      listedHands.map((link) => [
        cardsIn(link),
        link.textContent.replace(/\s+/g, " ").trim().split(" ").at(-1),
      ]),
    ).to.deep.equal([
      [["Ah", "Kh"], "$300"],
      [["Qc", "Jc"], "$150"],
      [["Ah", "Kh"], "$200"],
    ]);
  });
});
