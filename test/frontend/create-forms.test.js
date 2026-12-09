import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import "../../src/frontend/home.js";
import "../../src/frontend/tournaments.js";

/**
 * @param {Element} form
 * @param {string} label
 * @param {string} option
 */
async function choose(form, label, option) {
  const select = /** @type {HTMLSelectElement} */ (
    form.querySelector(`select[aria-label="${label}"]`)
  );
  select.value = [...select.options]
    .find((candidate) => candidate.text.trim() === option)
    .getAttribute("value");
  select.dispatchEvent(new Event("change"));
  await /** @type {import("lit").LitElement} */ (form).updateComplete;
}

/** @param {Element} form @param {string} label */
const findButton = (form, label) =>
  [...form.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === label,
  );

describe("game creation forms", () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  let requests;
  let logged;

  beforeEach(() => {
    requests = [];
    logged = [];
    console.error = (...args) => logged.push(args);
    globalThis.fetch = async (url, options) => {
      requests.push([url, JSON.parse(options.body)]);
      return Response.json({ id: "new1", type: url.slice(1) });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  });

  async function renderHome() {
    return fixture(html`<phg-home></phg-home>`);
  }

  async function renderTournaments() {
    const form = await fixture(html`<phg-tournaments></phg-tournaments>`);
    form.user = { email: "player@example.com" };
    await form.updateComplete;
    return form;
  }

  /** @param {Element} form */
  async function pickSitAndGo(form) {
    form.querySelector('input[value="sitngo"]').click();
    await form.updateComplete;
  }

  for (const { game, render, setUp, select, option, button, request } of [
    {
      game: "cash table",
      render: renderHome,
      setUp: async () => {},
      select: "Stakes",
      option: "$0.50/$1",
      button: "Create Game",
      request: ["/cash", { small: 50, big: 100 }],
    },
    {
      game: "Sit & Go",
      render: renderHome,
      setUp: pickSitAndGo,
      select: "Buy-In",
      option: "$20",
      button: "Create Game",
      request: ["/sitngo", { buyIn: 2000 }],
    },
    {
      game: "tournament",
      render: renderTournaments,
      setUp: async () => {},
      select: "Buy-In",
      option: "$50",
      button: "Create Tournament",
      request: ["/mtt", { buyIn: 5000 }],
    },
  ]) {
    it(`creates a ${game} with the chosen ${select.toLowerCase()}`, async () => {
      const form = await render();
      await setUp(form);
      await choose(form, select, option);

      findButton(form, button).click();
      await waitUntil(() => requests.length, "posts the game");

      expect(requests[0][0]).to.equal(request[0]);
      expect(requests[0][1]).to.include(request[1]);
    });
  }

  for (const [page, render, label, message] of [
    ["home", renderHome, "Create Game", "Failed to create game:"],
    [
      "tournaments",
      renderTournaments,
      "Create Tournament",
      "Failed to create tournament:",
    ],
  ]) {
    it(`logs a failed create on the ${page} page and offers it again`, async () => {
      globalThis.fetch = async () => new Response(null, { status: 503 });
      const form = await render();

      findButton(form, label).click();
      await waitUntil(() => logged.length, "logs the failure");
      await form.updateComplete;

      expect(
        logged.map(([text, error]) => [text, error.message]),
      ).to.deep.equal([[message, "503"]]);
      expect(findButton(form, label).disabled).to.equal(false);
    });
  }
});
