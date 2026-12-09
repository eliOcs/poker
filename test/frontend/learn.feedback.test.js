import { fixture, html, expect, waitUntil } from "@open-wc/testing";
import { learnScenario, openFollowupScenario } from "./fixtures/learn.js";
import "../../src/frontend/learn.js";

const baseEvaluation = {
  actions: ["fold", "call", "raise"],
  expected: [0, 0, 100],
  grade: "optimal",
  distributionMatch: true,
  playability: { cards: [], situation: [] },
  actionsMatch: true,
  frequencyMatch: true,
  sizingMatch: true,
  raiseTo: 3,
  explanation: "Raising takes the lead.",
  lessonNotes: [],
  page: 182,
  chart: 32,
  hands: { AA: [0, 0, 100] },
  rangeTotals: [60, 10, 30],
};

/** @param {string} text */
const squash = (text) => text.replace(/\s+/g, " ").trim();

/**
 * @param {Element} el
 * @param {string} label
 */
const findButton = (el, label) =>
  [...el.querySelectorAll("button")].find(
    (b) => b.textContent.trim() === label,
  );

/**
 * @param {Element} el
 * @param {string} label
 */
async function press(el, label) {
  findButton(el, label).click();
  await el.updateComplete;
}

/**
 * @param {Element} el
 * @param {string} action
 * @param {number} value
 */
async function slide(el, action, value) {
  const input = el.querySelector(`input[aria-label="${action}"]`);
  input.value = String(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await el.updateComplete;
}

/** @param {Element} el @param {string} label */
const chart = (el, label) =>
  el
    .querySelector('[aria-label="Your strategy"]')
    .querySelector(`section[aria-label="${label}"]`);

describe("Learn feedback", () => {
  let originalFetch;
  let evaluation;
  let scenario;

  beforeEach(() => {
    originalFetch = window.fetch;
    evaluation = baseEvaluation;
    scenario = learnScenario;
    window.fetch = async (url) =>
      Response.json(String(url).endsWith("evaluate") ? evaluation : scenario);
  });

  afterEach(() => {
    window.fetch = originalFetch;
  });

  /**
   * Opening details is the app's job; it sets the element's rangeOpen.
   * @param {import("../../src/frontend/learn.js").Learn} el
   */
  async function openDetails(el) {
    el.rangeOpen = true;
    await el.updateComplete;
  }

  /** @param {Element} el */
  async function raiseToThreeBigBlinds(el) {
    await waitUntil(() => el.querySelector('input[aria-label="Raise"]'));
    await slide(el, "Raise", 100);
    await press(el, "Continue");
    await press(el, "3 BB");
    await press(el, "Check strategy");
    await waitUntil(() => findButton(el, "Details"), "grades");
  }

  for (const [difference, result, recommended] of [
    [
      "mix",
      { distributionMatch: false, expected: [50, 0, 50] },
      "Fold 50% Raise 50% Raise to 3 BB",
    ],
    [
      "size",
      { sizingMatch: false, raiseTo: 2.5 },
      "Raise 100% Raise to 2.5 BB",
    ],
  ]) {
    it(`shows your strategy next to the recommended one when the ${difference} differs`, async () => {
      evaluation = { ...baseEvaluation, ...result };
      const el = await fixture(html`<phg-learn></phg-learn>`);

      await raiseToThreeBigBlinds(el);

      expect(squash(chart(el, "Recommended").textContent)).to.equal(
        `Recommended ${recommended}`,
      );
      expect(squash(chart(el, "Your strategy").textContent)).to.equal(
        "Your strategy Raise 100% Raise to 3 BB",
      );
    });
  }

  it("shows only the recommended strategy when yours matches it", async () => {
    const el = await fixture(html`<phg-learn></phg-learn>`);

    await raiseToThreeBigBlinds(el);

    expect(squash(chart(el, "Recommended").textContent)).to.equal(
      "Raise 100% Raise to 3 BB",
    );
    expect(chart(el, "Your strategy")).to.equal(null);
  });

  it("lists what the situation means for the hand in the details", async () => {
    evaluation = {
      ...baseEvaluation,
      playability: {
        cards: [],
        situation: [
          { title: "Out of position", text: "The big blind acts after you." },
        ],
      },
    };
    const el = await fixture(html`<phg-learn></phg-learn>`);
    await raiseToThreeBigBlinds(el);

    await openDetails(el);

    const details = el.querySelector('dialog[aria-label^="Range:"]');
    const situation = [...details.querySelectorAll("h2")].find(
      (heading) => heading.textContent === "This situation",
    );
    expect(squash(situation.parentElement.textContent)).to.include(
      "Out of position The big blind acts after you.",
    );
  });

  for (const [openingAction, action, opened, reraised] of [
    [
      undefined,
      "4-bet",
      "Open frequency: 60%.",
      "4-bet frequency after opening: 50%.",
    ],
    [
      "Limp",
      "Limp-reraise",
      "Limp frequency: 60%.",
      "Limp-reraise frequency after limping: 50%.",
    ],
  ]) {
    it(`explains an opponent hand's ${opened.split(" ")[0].toLowerCase()} and re-raise frequencies`, async () => {
      evaluation = {
        ...baseEvaluation,
        opponentRange: {
          position: "SB",
          action,
          raiseTo: 22,
          totalWeight: 1,
          openingAction,
          hands: rangeWithOnlyKings({
            frequency: 50,
            openingFrequency: 60,
            combinations: 4,
            blockedCombinations: 0,
            probability: 100,
          }),
        },
      };
      scenario = openFollowupScenario("BTN", "SB");
      const el = await fixture(html`<phg-learn></phg-learn>`);
      await waitUntil(() => el.querySelector('input[aria-label="Fold"]'));
      await slide(el, "Fold", 100);
      await press(el, "Check strategy");
      await waitUntil(() => findButton(el, "Details"), "grades");
      await openDetails(el);

      const kings = el.querySelector('[aria-label="KK: 100.00% probability"]');
      const tooltip = el.querySelector(
        `#${kings.getAttribute("aria-describedby")}`,
      );

      kings.click();

      expect(tooltip.matches(":popover-open")).to.equal(true);
      const info = squash(tooltip.textContent);
      expect(info).to.include(opened);
      expect(info).to.include(reraised);
    });
  }
});

/** @param {object} kings */
function rangeWithOnlyKings(kings) {
  const ranks = [..."AKQJT98765432"];
  return Object.fromEntries(
    ranks.flatMap((rank, row) =>
      ranks.map((other, col) => {
        const hand =
          row === col
            ? rank + other
            : row < col
              ? `${rank}${other}s`
              : `${other}${rank}o`;
        return [
          hand,
          hand === "KK"
            ? kings
            : {
                frequency: 0,
                combinations: 4,
                blockedCombinations: 0,
                probability: 0,
              },
        ];
      }),
    ),
  );
}
