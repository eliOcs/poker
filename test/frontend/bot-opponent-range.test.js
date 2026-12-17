import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import { HAND_ORDER } from "../../src/shared/hand-classes.js";
import { createMockGameWithPlayers } from "./setup.js";
import "../../src/frontend/index.js";

const buildHands = (overrides = {}) =>
  Object.fromEntries(
    HAND_ORDER.map((h) => [
      h,
      overrides[h] ?? {
        probability: 0,
        combinations: 6,
        blockedCombinations: 0,
      },
    ]),
  );

const preflopRange = () =>
  Response.json({
    seat: 1,
    playerName: "Ada",
    position: "UTG",
    street: "preflop",
    actions: [
      { street: "preflop", action: "raise", amount: 250 },
      { street: "preflop", action: "call", amount: 900 },
    ],
    hands: buildHands({
      AA: { probability: 100, combinations: 1, blockedCombinations: 5 },
    }),
  });

const flopRange = () =>
  Response.json({
    seat: 1,
    playerName: "Ada",
    position: "UTG",
    street: "flop",
    actions: [
      { street: "preflop", action: "raise", amount: 250 },
      { street: "flop", action: "check" },
      { street: "turn", action: "bet", amount: 600, isAllIn: true },
    ],
    hands: buildHands({
      KQs: {
        probability: 80,
        combinations: 3,
        blockedCombinations: 1,
        combos: [
          { cards: ["Kh", "Qh"], probability: 55 },
          { cards: ["Ks", "Qs"], probability: 25 },
        ],
      },
      QQ: { probability: 20, combinations: 6, blockedCombinations: 0 },
    }),
  });

/** @param {string} [name] */
async function mount(name = "Ada") {
  const el = await fixture(
    html`<phg-game game-id="bot123" .gameKind=${"bots"}></phg-game>`,
  );
  const state = createMockGameWithPlayers();
  state.blinds = { ante: 0, small: 50, big: 100 };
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

  it("loads preflop and postflop expected ranges with actions, combo breakdown, errors, and cancellation", async () => {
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
    resolveFetch(preflopRange());
    await waitUntil(() =>
      el.querySelector('dialog[aria-label="Ada (UTG) — Expected range"]'),
    );
    expect(el.querySelector(".bot-range-actions").textContent.trim()).to.equal(
      "Preflop: raised to 2.5 BB, called 9 BB",
    );
    const aa = el.querySelector('button[aria-label="AA: 100.00% probability"]');
    aa.click();
    expect(
      el
        .querySelector(`#${aa.getAttribute("aria-describedby")}`)
        .textContent.replace(/\s+/g, " ")
        .trim(),
    ).to.equal(
      "AA: 100.00% probability 1 available combination after removing your cards.",
    );
    await close(el);

    window.fetch = async () => flopRange();
    click(el, "Ada");
    await waitUntil(() => el.querySelector(".bot-range-actions"));
    expect(el.querySelector(".bot-range-actions").textContent.trim()).to.equal(
      "Preflop: raised to 2.5 BB · Flop: checked · Turn: bet 6 BB (all-in)",
    );
    const kqs = el.querySelector(
      'button[aria-label="KQs: 80.00% probability"]',
    );
    kqs.click();
    const kqsTip = el.querySelector(`#${kqs.getAttribute("aria-describedby")}`);
    expect(kqsTip.textContent.replace(/\s+/g, " ").trim()).to.include(
      "3 available combinations after removing the board and your cards.",
    );
    expect(kqsTip.querySelectorAll(".bot-range-combos li").length).to.equal(2);
    expect(kqsTip.querySelectorAll(".bot-range-card--red").length).to.equal(2);
    const qq = el.querySelector('button[aria-label="QQ: 20.00% probability"]');
    qq.click();
    expect(
      el
        .querySelector(`#${qq.getAttribute("aria-describedby")}`)
        .textContent.replace(/\s+/g, " ")
        .trim(),
    ).to.equal("QQ: 20.00% probability 6 available combinations.");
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
      (res) => res(preflopRange()),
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
