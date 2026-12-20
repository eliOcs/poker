import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { answerStep, getStepView } from "../../src/backend/learn-chapter.js";
import { findChapter } from "../../src/backend/learn-chapters.js";
import { HOW_A_HAND_WORKS } from "../../src/backend/learn-chapter-how-a-hand-works.js";

const chapter = findChapter("how-a-hand-works");

/** @param {"say" | "act"} kind */
function firstStep(kind) {
  return chapter.steps.findIndex((step) => step.entry.kind === kind);
}

/**
 * Answers every step as the script expects, collecting the views.
 * @param {import("../../src/backend/learn-chapter.js").Chapter} chapter
 */
function playThrough(chapter) {
  const views = [getStepView(chapter, 0)];
  for (;;) {
    const current = /** @type {(typeof views)[number]} */ (views.at(-1));
    const step = /** @type {(typeof chapter.steps)[number]} */ (
      chapter.steps[current.index]
    );
    const result = answerStep(chapter, current.index, {
      action: step.entry.kind === "act" ? step.entry.expect : "next",
    });
    assert.equal(result.correct, true);
    if ("finished" in result) return views;
    if ("next" in result) views.push(result.next);
  }
}

describe("learn chapters", () => {
  it("plays How a hand works through every street to a showdown the learner wins", () => {
    const views = playThrough(chapter);

    assert.deepEqual(
      [...new Set(views.map(({ view }) => view.hand.phase))],
      ["preflop", "flop", "turn", "river", "waiting"],
    );
    assert.deepEqual(
      views.at(-1)?.view.board.cards,
      HOW_A_HAND_WORKS.hands[0]?.board,
      "deals the scripted board in order",
    );
    assert.deepEqual(views.at(-1)?.view.winnerMessage, {
      isSplit: false,
      playerName: "You",
      handRank: "Straight, 10 high",
      amount: 850,
    });
  });

  it("plays Hand rankings to three showdowns: a higher kind, a kicker, a split pot", () => {
    const views = playThrough(findChapter("hand-rankings"));
    const results = new Set(
      views.flatMap(({ view }) =>
        view.winnerMessage ? [JSON.stringify(view.winnerMessage)] : [],
      ),
    );
    const river = views.find(({ view }) => view.hand.phase === "river");

    assert.deepEqual(
      [...results].map((result) => JSON.parse(result)),
      [
        {
          isSplit: false,
          playerName: "You",
          handRank: "Flush, A high",
          amount: 250,
        },
        {
          isSplit: false,
          playerName: "You",
          handRank: "Pair of Ks",
          amount: 250,
        },
        { isSplit: true, handRank: "Straight, 9 high", amount: 250 },
      ],
    );
    assert.deepEqual(river?.lead, [], "skips to the river unseen");
  });

  it("keeps the opponent's cards and the expected answers from the learner until showdown", () => {
    const step = getStepView(chapter, firstStep("act"));
    const opponent = step.view.seats.find(
      (seat) => !seat.empty && seat.player.id === "charon",
    );

    assert.ok(opponent && !opponent.empty);
    assert.deepEqual(opponent.cards, ["??", "??"]);
    assert.deepEqual(Object.keys(step).sort(), [
      "chapter",
      "count",
      "focus",
      "index",
      "kind",
      "lead",
      "line",
      "view",
    ]);
  });

  it("lets the learner watch each player act in turn before the coach explains", () => {
    const step = getStepView(chapter, firstStep("act"));
    const playing = (/** @type {typeof step.view} */ view) =>
      view.seats.filter((seat) => !seat.empty && !seat.folded).length;

    assert.deepEqual(
      [...step.lead, step.view].map(playing),
      [6, 5, 4, 4, 3, 2],
      "one fold at a time, then Charon's call",
    );
    assert.deepEqual(getStepView(chapter, 0).lead, []);
  });

  it("explains a legal action other than the expected one, and refuses an illegal one", () => {
    const index = firstStep("act");

    assert.deepEqual(answerStep(chapter, index, { action: "fold" }), {
      correct: false,
      line: "Folding throws your cards away when staying in costs nothing. Tap Check.",
    });
    assert.throws(() => answerStep(chapter, index, { action: "call" }), {
      status: 400,
    });
  });

  it("falls back to a general hint for a legal action the script did not foresee", () => {
    const index = chapter.steps.findIndex(
      (step) => step.entry.kind === "act" && !step.entry.wrong,
    );

    const result = answerStep(chapter, index, { action: "bet", amount: 100 });

    assert.equal(result.correct, false);
    assert.match("line" in result ? result.line : "", /try what I suggested/);
  });

  it("takes Next only on a coach's line, and actions only at the table", () => {
    assert.throws(
      () => answerStep(chapter, firstStep("act"), { action: "next" }),
      { status: 400 },
    );
    assert.throws(
      () => answerStep(chapter, firstStep("say"), { action: "check" }),
      { status: 400 },
    );
  });

  it("finds no step past the end, and no unknown chapter", () => {
    assert.throws(() => getStepView(chapter, chapter.steps.length), {
      status: 404,
    });
    assert.throws(() => findChapter("missing"), { status: 404 });
  });
});
