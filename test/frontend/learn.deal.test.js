import { fixture, html, expect, waitUntil } from "@open-wc/testing";
import { createFakeClock } from "./fake-clock.js";
import { learnScenario, followupScenario } from "./fixtures/learn.js";
import "../../src/frontend/learn.js";

const STEP_MS = 900;

const replayedScenario = {
  ...followupScenario(),
  replay: [
    { seats: learnScenario.seats },
    { seats: learnScenario.seats, action: { seat: 0, action: "fold" } },
    {
      seats: learnScenario.seats,
      action: { seat: 4, action: "call", amount: 500 },
    },
    {
      seats: learnScenario.seats,
      action: { seat: 5, action: "raise", amount: 1750 },
    },
  ],
};

/** @param {Element} el */
const panel = (el) =>
  /** @type {HTMLElement} */ (el.querySelector('[aria-label="Your strategy"]'));

/**
 * Resolves once the element renders a state, without timers the fake clock
 * would hold back.
 * @param {Element} el
 * @param {() => unknown} predicate
 */
function rendered(el, predicate) {
  return new Promise((resolve) => {
    const observer = new MutationObserver(check);
    function check() {
      if (!predicate()) return;
      observer.disconnect();
      resolve(undefined);
    }
    observer.observe(el, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    check();
  });
}

/**
 * @param {Element} el
 * @param {string} label
 */
const findButton = (el, label) =>
  [...el.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === label,
  );

describe("Learn dealing a hand", () => {
  let originalFetch;
  let clock;

  beforeEach(() => {
    originalFetch = window.fetch;
    window.fetch = async () => Response.json(replayedScenario);
    clock = createFakeClock();
  });

  afterEach(() => {
    clock.restore();
    window.fetch = originalFetch;
  });

  it("plays the earlier actions in turn before asking for a decision", async () => {
    const el = await fixture(html`<phg-learn></phg-learn>`);
    await rendered(el, () =>
      panel(el).textContent.includes("Playing to your turn"),
    );
    const shown = [panel(el).querySelector('[role="status"]').textContent];

    for (let step = 1; step < replayedScenario.replay.length; step++) {
      clock.advance(STEP_MS);
      await el.updateComplete;
      shown.push(panel(el).querySelector('[role="status"]').textContent);
    }
    clock.advance(STEP_MS);
    await el.updateComplete;

    expect(shown).to.deep.equal([
      "Watch the action before your turn.",
      "UTG folds.",
      "You call to 1 BB.",
      "BB raises to 3.5 BB.",
    ]);
    expect(panel(el).querySelector("h2").textContent).to.equal(
      "How would you play this hand?",
    );
  });

  it("does not play a hand that arrives after the lesson was removed", async () => {
    let lesson;
    window.fetch = async () => ({
      ok: true,
      json: async () => {
        lesson.remove();
        return replayedScenario;
      },
    });
    lesson = document.createElement("phg-learn");
    document.body.append(lesson);

    await rendered(
      lesson,
      () => panel(lesson)?.getAttribute("aria-busy") === "false",
    );

    expect(panel(lesson).textContent).not.to.include("Playing to your turn");
  });

  it("skips the replay to the decision", async () => {
    const el = await fixture(html`<phg-learn></phg-learn>`);
    await rendered(el, () => findButton(el, "Skip to decision"));

    findButton(el, "Skip to decision").click();
    await el.updateComplete;
    clock.advance(STEP_MS);
    await el.updateComplete;

    expect(panel(el).querySelector("h2").textContent).to.equal(
      "How would you play this hand?",
    );
  });
});

describe("Learn failing to deal", () => {
  let originalFetch;

  afterEach(() => {
    window.fetch = originalFetch;
  });

  it("deals again when the first hand could not be reached", async () => {
    originalFetch = window.fetch;
    window.fetch = async () => new Response("Unavailable", { status: 503 });
    const el = await fixture(html`<phg-learn></phg-learn>`);
    await waitUntil(() => findButton(el, "Try again"), "offers a retry");
    expect(panel(el).querySelector('[role="alert"]').textContent).to.equal(
      "Could not reach the lesson. Please try again.",
    );
    window.fetch = async () => Response.json(learnScenario);

    findButton(el, "Try again").click();

    await waitUntil(
      () =>
        panel(el).querySelector("h2")?.textContent ===
        "How would you play this hand?",
      "deals the hand",
    );
    expect(panel(el).querySelector('[role="alert"]')).to.equal(null);
  });
});
