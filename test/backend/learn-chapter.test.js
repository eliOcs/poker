import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getStepView } from "../../src/backend/learn-chapter.js";
import { findChapter } from "../../src/backend/learn-chapters.js";
import { HOW_A_HAND_WORKS } from "../../src/backend/learn-chapter-how-a-hand-works.js";

const chapter = findChapter("how-a-hand-works");
const views = chapter.steps.map((_, index) => getStepView(chapter, index));

describe("learn chapters", () => {
  it("plays How a hand works through every street to a showdown the learner wins", () => {
    assert.deepEqual(
      [...new Set(views.map(({ view }) => view.hand.phase))],
      ["preflop", "flop", "turn", "river", "waiting"],
    );
    assert.deepEqual(
      views.at(-1)?.view.board.cards,
      HOW_A_HAND_WORKS.board,
      "deals the scripted board in order",
    );
    assert.deepEqual(views.at(-1)?.view.winnerMessage, {
      isSplit: false,
      playerName: "You",
      handRank: "Straight, 10 high",
      amount: 800,
    });
  });

  it("keeps the opponent's cards and the expected answers from the learner until showdown", () => {
    const step = /** @type {(typeof views)[number]} */ (
      views.find(({ kind }) => kind === "act")
    );
    const opponent = step.view.seats[1];

    assert.ok(!opponent.empty);
    assert.deepEqual(opponent.cards, ["??", "??"]);
    assert.deepEqual(Object.keys(step).sort(), [
      "chapter",
      "count",
      "focus",
      "index",
      "kind",
      "line",
      "view",
    ]);
  });

  it("finds no step past the end, and no unknown chapter", () => {
    assert.throws(() => getStepView(chapter, chapter.steps.length), {
      status: 404,
    });
    assert.throws(() => findChapter("missing"), { status: 404 });
  });
});
