import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import { OriginalFetch } from "./setup.js";
import "../../src/frontend/learn-modes.js";

/** @param {() => Promise<Response>} answer */
async function renderWithProgress(answer) {
  globalThis.fetch = answer;
  return fixture(html`<phg-learn-modes></phg-learn-modes>`);
}

/** @param {Element} element */
function cards(element) {
  return [...element.querySelectorAll(".mode")].map((card) => ({
    title: card.querySelector("h2")?.textContent?.trim(),
    next: card.classList.contains("next"),
    finished: Boolean(card.querySelector('[aria-label="Finished"]')),
  }));
}

describe("phg-learn-modes", () => {
  afterEach(() => {
    globalThis.fetch = OriginalFetch;
  });

  it("checks off finished chapters and points at the stage after them", async () => {
    const element = await renderWithProgress(async () =>
      Response.json({ finished: ["how-a-hand-works"] }),
    );

    await waitUntil(() => element.querySelector(".next"));

    expect(cards(element)).to.deep.equal([
      { title: "How a hand works", next: false, finished: true },
      { title: "Hand rankings", next: true, finished: false },
      { title: "Blinds and positions", next: false, finished: false },
      { title: "No-limit betting", next: false, finished: false },
      { title: "Preflop trainer", next: false, finished: false },
      { title: "Play vs bots", next: false, finished: false },
    ]);
  });

  it("points a newcomer at the first chapter", async () => {
    const element = await renderWithProgress(async () =>
      Response.json({ finished: [] }),
    );

    await waitUntil(() => element.querySelector(".next"));

    expect(element.querySelector(".next h2")).to.have.trimmed.text(
      "How a hand works",
    );
  });

  it("marks nothing when the progress cannot be loaded", async () => {
    const element = await renderWithProgress(async () => {
      throw new TypeError("offline");
    });
    await element.updateComplete;

    expect(element.querySelector('.next, [aria-label="Finished"]')).to.equal(
      null,
    );
  });
});
