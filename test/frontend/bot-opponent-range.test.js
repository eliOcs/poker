import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import { HAND_ORDER } from "../../src/shared/hand-classes.js";
import { createMockGameWithPlayers } from "./setup.js";
import "../../src/frontend/index.js";

const mockRange = () =>
  Response.json({
    seat: 1,
    playerName: "Ada",
    position: "UTG",
    hands: Object.fromEntries(
      HAND_ORDER.map((h) => [h, { probability: h === "AA" ? 100 : 0 }]),
    ),
  });

/** @param {string} [name] */
async function mount(name = "Ada") {
  const el = await fixture(
    html`<phg-game game-id="bot123" .gameKind=${"bots"}></phg-game>`,
  );
  const state = createMockGameWithPlayers();
  state.seats[1] = {
    ...state.seats[1],
    player: { id: "botada", ...(name ? { name } : {}), bot: true },
    canInspectRange: true,
  };
  el.game = state;
  await el.updateComplete;
  return el;
}

describe("bot opponent expected range modal", () => {
  let originalFetch;
  beforeEach(() => (originalFetch = window.fetch));
  afterEach(() => (window.fetch = originalFetch));

  it("loads an opponent's expected range on click, shows errors, and ignores late responses", async () => {
    let resolveFetch;
    window.fetch = () => new Promise((r) => (resolveFetch = r));
    const el = await mount();
    const click = (r, w) =>
      r
        .querySelector(`button[aria-label="Inspect ${w}'s expected range"]`)
        .click();
    const close = async (r) => {
      r.querySelector(".modal-close").click();
      await r.updateComplete;
    };

    click(el, "Ada");
    await el.updateComplete;
    expect(el.querySelector('[role="status"]').textContent).to.include(
      "Loading",
    );
    resolveFetch(mockRange());
    await waitUntil(() =>
      el.querySelector('dialog[aria-label="Ada (UTG) — Expected range"]'),
    );
    const aa = el.querySelector('button[aria-label="AA: 100.00% probability"]');
    aa.click();
    expect(
      el
        .querySelector(`#${aa.getAttribute("aria-describedby")}`)
        .textContent.trim(),
    ).to.equal("AA: 100.00% probability");
    await close(el);
    expect(el.querySelector("phg-modal")).to.equal(null);

    const unnamed = await mount("");
    window.fetch = async () =>
      Response.json({ error: "No range" }, { status: 409 });
    click(unnamed, "Seat 2");
    await waitUntil(() => unnamed.querySelector('[role="alert"]'));
    expect(unnamed.querySelector('[role="alert"]').textContent).to.equal(
      "No range",
    );
    await close(unnamed);

    for (const settle of [
      (res) => res(mockRange()),
      (_, rej) => rej(new Error("err")),
    ]) {
      let finish;
      window.fetch = () =>
        new Promise((res, rej) => (finish = () => settle(res, rej)));
      click(unnamed, "Seat 2");
      await unnamed.updateComplete;
      await close(unnamed);
      finish();
      await Promise.resolve();
      expect(unnamed.querySelector("phg-modal")).to.equal(null);
    }
  });
});
