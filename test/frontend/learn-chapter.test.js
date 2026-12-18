import { fixture, html, expect, waitUntil } from "@open-wc/testing";
import { OriginalFetch } from "./setup.js";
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
  view: view([]),
};
const act = {
  index: 1,
  count: 3,
  kind: "act",
  line: "Tap Check.",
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
