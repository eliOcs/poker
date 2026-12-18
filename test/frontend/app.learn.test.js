import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import { OriginalFetch } from "./setup.js";
import { createMockUser } from "./app-test-helpers.js";
import { learnScenario } from "./fixtures/learn.js";
import "../../src/frontend/app.js";

const evaluation = {
  actions: ["fold", "call", "raise"],
  expected: [100, 0, 0],
  grade: "optimal",
  distributionMatch: true,
  playability: { cards: [], situation: [] },
  actionsMatch: true,
  frequencyMatch: true,
  sizingMatch: true,
  raiseTo: 0,
  explanation: "Folding keeps your range tight.",
  lessonNotes: [],
  page: 182,
  chart: 32,
  hands: { AA: [100, 0, 0] },
  rangeTotals: [100, 0, 0],
};

/**
 * @param {Element} root
 * @param {string} label
 */
function findButton(root, label) {
  return [...root.querySelectorAll("button")].find(
    (button) =>
      button.textContent.trim() === label ||
      button.getAttribute("aria-label") === label,
  );
}

describe("phg-app preflop trainer", () => {
  let element;

  beforeEach(async () => {
    globalThis.fetch = async (url) => {
      if (url === "/api/users/me") return Response.json(createMockUser());
      if (String(url).endsWith("evaluate")) return Response.json(evaluation);
      return Response.json(learnScenario);
    };
    history.replaceState({}, "", "/learn/preflop");
    element = await fixture(html`<phg-app></phg-app>`);
  });

  afterEach(() => {
    globalThis.fetch = OriginalFetch;
    history.replaceState({}, "", "/");
  });

  const dialog = (label) =>
    element.querySelector(`phg-modal dialog[aria-label^="${label}"]`);

  it("opens settings from the learner's own seat", async () => {
    await waitUntil(() => findButton(element, "Open settings"));

    findButton(element, "Open settings").click();

    await waitUntil(() => dialog("Settings")?.open, "opens settings");
    expect(window.location.search).to.equal("?modal=settings");
  });

  it("opens the range details after a decision and closes them", async () => {
    await waitUntil(() => element.querySelector('input[aria-label="Fold"]'));
    const fold = element.querySelector('input[aria-label="Fold"]');
    fold.value = "100";
    fold.dispatchEvent(new Event("input", { bubbles: true }));
    await element.querySelector("phg-learn").updateComplete;
    findButton(element, "Check strategy").click();
    await waitUntil(() => findButton(element, "Details"), "shows feedback");

    findButton(element, "Details").click();

    await waitUntil(() => dialog("Range:")?.open, "opens the range");
    expect(window.location.search).to.equal("?modal=learn-details");

    findButton(dialog("Range:"), "Close").click();

    await waitUntil(() => !dialog("Range:"), "closes the range");
    expect(window.location.search).to.equal("");
  });
});

describe("phg-app learn chapter", () => {
  afterEach(() => {
    globalThis.fetch = OriginalFetch;
    history.replaceState({}, "", "/");
  });

  it("opens a chapter at its path", async () => {
    globalThis.fetch = async () => new Response("", { status: 503 });
    history.replaceState({}, "", "/learn/how-a-hand-works");
    const element = await fixture(html`<phg-app></phg-app>`);

    await waitUntil(() => findButton(element, "Try again"), "opens it");
  });
});
