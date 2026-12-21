import { fixture, html, expect, waitUntil } from "@open-wc/testing";
import { OriginalFetch } from "./setup.js";
import { createFakeClock } from "./fake-clock.js";
import { rendered } from "./rendered.js";
import { learnScenario } from "./fixtures/learn.js";
import "../../src/frontend/learn-chapter.js";

/** @param {object[]} actions */
function view(actions) {
  return {
    ...learnScenario,
    button: 3,
    board: { cards: [] },
    hand: { phase: "preflop", totalPot: 750, currentBet: 500 },
    seats: learnScenario.seats.map((seat) =>
      seat.isCurrentPlayer ? { ...seat, actions } : seat,
    ),
  };
}

const say = {
  index: 0,
  count: 2,
  kind: "say",
  line: "These are your **hole cards**.",
  lead: [],
  view: view([]),
};
const act = {
  index: 1,
  count: 3,
  kind: "act",
  line: "Tap Check.",
  lead: [],
  view: view([{ action: "check" }, { action: "allIn", amount: 9900 }]),
};
const last = { ...say, index: 2, count: 3, line: "That's a whole hand." };

/** @param {Element} root @param {string} label */
function button(root, label) {
  return /** @type {HTMLElement} */ (
    [...root.querySelectorAll("button, a")].find((element) =>
      element.textContent.trim().startsWith(label),
    )
  );
}

/** @param {Element} element */
function coachLine(element) {
  return element.querySelector(".learn-coach")?.textContent.trim();
}

describe("Learn chapter", () => {
  let answers;
  let replies;

  beforeEach(() => {
    answers = [];
    replies = [];
    globalThis.fetch = async (url, init) => {
      if (init?.method === "POST") answers.push(JSON.parse(init.body));
      const reply = replies.shift();
      return reply instanceof Response ? reply : Response.json(reply ?? say);
    };
  });

  afterEach(() => {
    globalThis.fetch = OriginalFetch;
  });

  async function open() {
    const element = await fixture(
      html`<phg-learn-chapter
        .chapter=${{ slug: "how-a-hand-works" }}
      ></phg-learn-chapter>`,
    );
    await waitUntil(() => coachLine(element), "shows the first line");
    return element;
  }

  it("walks the learner through the coach's lines and the table's actions", async () => {
    const element = await open();
    expect(element.querySelector(".learn-coach strong")).to.have.text(
      "hole cards",
    );
    expect(coachLine(element)).to.equal("These are your hole cards.");

    replies.push({ correct: true, next: act });
    button(element, "Next").click();
    await waitUntil(() => button(element, "Check"), "offers the table");
    replies.push({ correct: false, line: "Not all of them! Tap Check." });
    button(element, "All").click();
    await waitUntil(() => coachLine(element)?.startsWith("Not all"));
    replies.push({ correct: true, next: last });
    button(element, "Check").click();
    await waitUntil(() => button(element, "Finish"), "ends on Finish");
    replies.push({ correct: true, finished: true });
    button(element, "Finish").click();
    await waitUntil(() => button(element, "Back to"), "ends the chapter");

    expect(answers).to.deep.equal([
      { action: "next" },
      { action: "allIn" },
      { action: "check" },
      { action: "next" },
    ]);
    expect(button(element, "Back to Learn").getAttribute("href")).to.equal(
      "/learn",
    );
  });

  it("points at what the coach talks about, until the chapter ends", async () => {
    replies.push({ ...say, focus: { target: "seat", seat: 3 } });
    const element = await open();
    expect(element.dataset.focus).to.equal("seat");
    expect(element.querySelector("phg-seat.learn-focus").dataset.seat).to.equal(
      "3",
    );

    replies.push({
      correct: true,
      next: { ...act, focus: { target: "action", action: "check" } },
    });
    button(element, "Next").click();
    await waitUntil(() => element.dataset.focus === "action");
    expect(element.querySelector("phg-action-panel").dataset.focus).to.equal(
      "check",
    );
    expect(element.querySelector("phg-seat.learn-focus")).to.not.exist;

    element.finished = true;
    await element.updateComplete;
    expect(element.dataset.focus).to.be.undefined;
  });

  it("asks who wins with a button for each player with a hand, and one for a split pot", async () => {
    const showdown = view([]);
    showdown.seats = showdown.seats.map((seat, index) =>
      index === 5 && !seat.empty
        ? { ...seat, player: { ...seat.player, name: undefined } }
        : seat,
    );
    replies.push({ ...say, kind: "winner", line: "Who wins?", view: showdown });
    const element = await open();
    const choices = () =>
      /** @type {HTMLButtonElement[]} */ ([
        ...element.querySelectorAll(".pick-one button"),
      ]);
    const labels = choices().map((choice) => choice.textContent.trim());

    replies.push({ correct: false, line: "Look again." });
    choices()[1]?.click();
    choices()[1]?.click();
    await waitUntil(() => coachLine(element) === "Look again.");
    replies.push({ correct: false, line: "Not a tie." });
    button(element, "Split pot").click();
    await waitUntil(() => coachLine(element) === "Not a tie.");
    replies.push({ correct: true, next: last });
    choices()[0]?.click();
    await waitUntil(() => button(element, "Finish"), "moves on");

    expect(labels.slice(1)).to.deep.equal(["Seat 6", "Split pot"]);
    expect(answers).to.deep.equal([
      { action: "pickWinner", winner: 5 },
      { action: "pickWinner", winner: "split" },
      { action: "pickWinner", winner: 4 },
    ]);
    expect(element.querySelector(".pick-one")).to.not.exist;
  });

  it("asks whose turn it is with a button for each player still in, and no split pot", async () => {
    replies.push({ ...say, kind: "nextToAct", line: "Whose turn?" });
    const element = await open();
    const choices = /** @type {HTMLButtonElement[]} */ ([
      ...element.querySelectorAll(".pick-one button"),
    ]);

    replies.push({ correct: true, next: last });
    choices[1]?.click();
    await waitUntil(() => button(element, "Finish"), "moves on");

    expect(choices).to.have.length(2);
    expect(answers).to.deep.equal([{ action: "pickPlayer", seat: 5 }]);
  });

  it("asks for the smallest raise with a button for each amount", async () => {
    replies.push({
      ...say,
      kind: "minRaise",
      line: "Smallest raise?",
      choices: [1000, 1500, 2000],
    });
    const element = await open();
    const choices = /** @type {HTMLButtonElement[]} */ ([
      ...element.querySelectorAll(".pick-one button"),
    ]);

    replies.push({ correct: true, next: last });
    choices[1]?.click();
    choices[1]?.click();
    await waitUntil(() => button(element, "Finish"), "moves on");

    expect(choices.map((choice) => choice.textContent.trim())).to.deep.equal([
      "2 BB",
      "3 BB",
      "4 BB",
    ]);
    expect(answers).to.deep.equal([{ action: "pickAmount", amount: 1500 }]);
  });

  it("marks the preset of the size the coach names, then the raise once it's sized", async () => {
    replies.push({
      ...act,
      focus: { target: "action", action: "raise" },
      amount: 1250,
      view: view([
        { action: "call", amount: 250 },
        { action: "raise", min: 1000, max: 50000, step: 250 },
      ]),
    });
    const element = await open();
    const suggested = () =>
      [...element.querySelectorAll("[data-suggested]")].map((marked) =>
        marked.textContent.trim().replace(/\s+/g, " "),
      );
    const before = suggested();

    button(element, "2.5 BB").click();
    await element.querySelector("phg-action-panel").updateComplete;

    expect(before).to.deep.equal(["2.5 BB"]);
    expect(suggested()).to.deep.equal(["Raise to 2.5 BB"]);
  });

  it("keeps up to three choices in a row, and splits more into two even rows", async () => {
    const fullTable = view([]);
    fullTable.seats = fullTable.seats.map((seat) => ({
      ...seat,
      folded: false,
    }));
    replies.push({ ...say, kind: "nextToAct", view: fullTable });
    const element = await open();
    const picker = /** @type {HTMLElement} */ (
      element.querySelector(".pick-one")
    );

    expect(picker.querySelectorAll("button")).to.have.length(6);
    expect(picker.style.getPropertyValue("--columns")).to.equal("3");
  });

  it("picks five of the learner's seven cards, lighting them up on the table", async () => {
    replies.push({
      ...say,
      kind: "bestHand",
      line: "Pick your best five.",
      view: { ...view([]), board: { cards: ["Ks", "Qs", "Js", "Ts", "2c"] } },
    });
    const element = await open();
    /** @param {string} card */
    const pick = (card) =>
      /** @type {HTMLElement} */ (
        [...element.querySelectorAll(".pick-card")].find(
          (picker) => picker.querySelector("phg-card").card === card,
        )
      ).click();
    const lit = () => [
      element.querySelector("phg-board").winningCards,
      element.querySelector("phg-seat.current-player").seat.winningCards,
    ];

    for (const card of ["2c", "As", "Ks", "Qs", "Js", "Ts"]) pick(card);
    await element.updateComplete;
    const full = button(element, "Confirm").disabled;
    pick("2c");
    pick("Ts");
    await element.updateComplete;
    const picked = ["As", "Ks", "Qs", "Js", "Ts"];
    expect(lit()).to.deep.equal([picked, picked]);
    replies.push({ correct: true, next: last });
    button(element, "Confirm").click();
    await waitUntil(() => button(element, "Finish"), "moves on");

    expect(full).to.equal(false);
    expect(answers).to.deep.equal([{ action: "pickCards", cards: picked }]);
    expect(element.querySelector(".pick-cards")).to.not.exist;
  });

  it("opens the hand rankings from the hand's name, which answers a rankings step", async () => {
    const ranked = {
      ...view([]),
      seats: view([]).seats.map((seat) =>
        seat.isCurrentPlayer
          ? { ...seat, handRank: "Pair of As", handName: "pair" }
          : seat,
      ),
    };
    replies.push({ ...say, kind: "rankings", line: "Tap it.", view: ranked });
    const element = await open();
    const panel = () => element.querySelector("phg-hand-rankings-panel");
    const nextButton = button(element, "Next");

    replies.push({ correct: true, next: { ...say, index: 1, view: ranked } });
    /** @type {HTMLElement} */ (
      element.querySelector(".current-hand-rank")
    ).click();
    await waitUntil(
      () => coachLine(element) === "These are your hole cards.",
      "moves on",
    );
    const opened = panel()?.handName;
    element.querySelector("phg-modal").dispatchEvent(new Event("close"));
    await element.updateComplete;
    const closed = panel();
    /** @type {HTMLElement} */ (
      element.querySelector(".current-hand-rank")
    ).click();
    await element.updateComplete;

    expect(nextButton).to.equal(undefined);
    expect([opened, closed]).to.deep.equal(["pair", null]);
    expect(panel()).to.exist;
    expect(answers).to.deep.equal([{ action: "openRankings" }]);
  });

  it("shows each other player's turn before the coach explains it", async () => {
    const element = await open();
    const clock = createFakeClock();
    /** @param {number} totalPot */
    const table = (totalPot) => ({
      ...view([]),
      hand: { phase: "preflop", totalPot, currentBet: 100 },
    });
    const pot = () => element.querySelector("phg-board").hand.totalPot;

    try {
      replies.push({
        correct: true,
        next: { ...act, lead: [table(150), table(250)] },
      });
      button(element, "Next").click();
      await rendered(element, () => pot() === 150);
      const turns = [
        [pot(), coachLine(element), button(element, "Next").disabled],
      ];
      clock.advance(900);
      await element.updateComplete;
      turns.push([pot(), coachLine(element), button(element, "Next").disabled]);
      clock.advance(900);
      await element.updateComplete;

      expect(turns).to.deep.equal([
        [150, "These are your hole cards.", true],
        [250, "These are your hole cards.", true],
      ]);
      expect([pot(), coachLine(element)]).to.deep.equal([750, "Tap Check."]);
    } finally {
      clock.restore();
    }
  });

  it("says when the lesson cannot be reached, keeping the learner's place", async () => {
    replies.push(new Response("", { status: 503 }));
    const element = await fixture(
      html`<phg-learn-chapter
        .chapter=${{ slug: "how-a-hand-works" }}
      ></phg-learn-chapter>`,
    );
    await waitUntil(() => button(element, "Try again"), "offers a retry");
    expect(element.querySelector("[role=alert]")).to.exist;

    button(element, "Try again").click();
    await waitUntil(() => coachLine(element), "starts the chapter");
    replies.push(new Response("", { status: 503 }));
    button(element, "Next").click();
    await waitUntil(() => element.querySelector("[role=alert]"));

    expect(coachLine(element)).to.equal("These are your hole cards.");
  });
});
