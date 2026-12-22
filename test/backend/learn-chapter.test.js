import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildChapter } from "../../src/backend/learn-chapter.js";
import { bigBlinds, bigBlindsToCents } from "../../src/shared/big-blinds.js";
import {
  answerStep,
  getStepView,
} from "../../src/backend/learn-chapter-answers.js";
import { findChapter } from "../../src/backend/learn-chapters.js";
import { HOW_A_HAND_WORKS } from "../../src/backend/learn-chapter-how-a-hand-works.js";

const chapter = findChapter("how-a-hand-works");

/** @param {"say" | "act"} kind */
function firstStep(kind) {
  return chapter.steps.findIndex((step) => step.entry.kind === kind);
}

/**
 * @typedef {import("../../src/backend/learn-chapter.js").Chapter} Chapter
 * @param {Chapter["steps"][number]} step
 * @returns {import("../../src/backend/learn-chapter-answers.js").StepAnswerType}
 */
function expectedAnswer(step) {
  if ("game" in step) {
    const { entry, game } = step;
    return "amount" in entry
      ? {
          action: entry.expect,
          amount: bigBlindsToCents(entry.amount, game.blinds.big),
        }
      : { action: entry.expect };
  }
  if ("winner" in step) return { action: "pickWinner", winner: step.winner };
  if ("acting" in step) return { action: "pickPlayer", seat: step.acting };
  if ("minimum" in step) return { action: "pickAmount", amount: step.minimum };
  if ("cards" in step)
    return { action: "pickCards", cards: ["Ah", "4h", "Kh", "7h", "2h"] };
  return { action: step.entry.kind === "rankings" ? "openRankings" : "next" };
}

/**
 * Answers every step as the script expects, collecting the views.
 * @param {Chapter} chapter
 */
function playThrough(chapter) {
  const views = [getStepView(chapter, 0)];
  for (;;) {
    const current = /** @type {(typeof views)[number]} */ (views.at(-1));
    const step = /** @type {(typeof chapter.steps)[number]} */ (
      chapter.steps[current.index]
    );
    const result = answerStep(chapter, current.index, expectedAnswer(step));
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
          amount: 200,
        },
        {
          isSplit: false,
          playerName: "You",
          handRank: "Pair of Ks",
          amount: 200,
        },
        { isSplit: true, handRank: "Straight, 9 high", amount: 200 },
      ],
    );
    assert.deepEqual(river?.lead, [], "skips to the river unseen");
  });

  it("plays No-limit betting from the smallest bet and raise to an all-in run out", () => {
    const views = playThrough(findChapter("no-limit-betting"));
    const allInHand = views.findIndex(({ view }) => view.button === 0);
    const limits = views
      .slice(0, allInHand)
      .flatMap(({ kind, view }) =>
        (
          (kind === "act" &&
            view.seats.find((seat) => !seat.empty && seat.isCurrentPlayer)
              ?.actions) ||
          []
        ).flatMap((action) =>
          "min" in action ? [[action.action, action.min]] : [],
        ),
      );
    const allIn = views.find(
      ({ kind, view }) => kind === "act" && view.button === 0,
    );
    const ranOut = views.findLast(({ view }) => view.button === 0);

    assert.deepEqual(limits, [
      ["raise", 200],
      ["bet", 100],
      ["raise", 600],
    ]);
    assert.equal(allIn?.amount, 1500, "all 15 BB of a short stack");
    assert.deepEqual(ranOut?.view.board.cards, ["Ad", "7c", "4s", "Kh", "2d"]);
    assert.deepEqual(ranOut?.view.winnerMessage, {
      isSplit: false,
      playerName: "You",
      handRank: "Pair of As",
      amount: 3150,
    });
  });

  it("asks who wins the main pot and the side pot an all-in player cannot win", () => {
    const noLimit = findChapter("no-limit-betting");
    const winners = noLimit.steps.flatMap((step) =>
      "winner" in step ? [step.winner] : [],
    );

    assert.deepEqual(winners, [1, 0], "Ada, then the learner");
  });

  it("shows each pot being won before asking about the next one", () => {
    const { steps } = findChapter("no-limit-betting");
    const views = steps
      .slice(steps.findIndex(({ entry }) => entry.kind === "winner"))
      .map(({ view }) => view);

    assert.deepEqual(
      views.map(({ hand, winnerMessage }) => winnerMessage ?? hand.pots),
      [
        [2450, 2000],
        {
          isSplit: false,
          playerName: "Ada",
          handRank: "Pair of As",
          amount: 2450,
        },
        [0, 2000],
        {
          isSplit: false,
          playerName: "You",
          handRank: "Pair of Ks",
          amount: 2000,
        },
      ],
    );
    assert.deepEqual(
      views.map(({ seats }) =>
        seats.flatMap((seat) =>
          !seat.empty && seat.winningCards
            ? [[seat.player.name, seat.handResult, seat.winningCards.length]]
            : [],
        ),
      ),
      [[], [["Ada", 2450, 5]], [], [["You", 2000, 5]]],
      "lights up only the pot's winner",
    );
    assert.deepEqual(
      views.map(({ seats: [, ada] }) =>
        ada && !ada.empty ? [ada.stack, ada.allIn] : undefined,
      ),
      [
        [0, true],
        [0, true],
        [2450, false],
        [2450, false],
      ],
      "Ada's stack holds the main pot while the side pot is played for",
    );
  });

  it("plays Blinds and positions as the button goes round: first to act, the big blind, the button", () => {
    const views = playThrough(findChapter("betting-basics"));
    const afterFolding = views.find(
      ({ view }) => view.button === 3 && view.hand.phase === "flop",
    );

    assert.deepEqual(
      [...new Set(views.map(({ view }) => view.button))],
      [3, 4, 0],
    );
    assert.equal(
      afterFolding?.lead.length,
      5,
      "watches the other five act after folding",
    );
    assert.deepEqual(
      views.flatMap(({ view }) =>
        view.winnerMessage ? [view.winnerMessage] : [],
      ),
      [
        {
          isSplit: false,
          playerName: "You",
          handRank: "Flush, K high",
          amount: 1250,
        },
        { isSplit: false, playerName: "You", amount: 1200 },
      ],
      "wins at a showdown, then when everyone else folds",
    );
  });

  it("asks who wins as the cards turn over, before the pot is awarded", () => {
    const rankings = findChapter("hand-rankings");
    const index = rankings.steps.findIndex(
      ({ entry }) => entry.kind === "winner",
    );
    const { view } = getStepView(rankings, index);
    const contenders = view.seats.filter((seat) => !seat.empty && !seat.folded);

    assert.equal(view.hand.phase, "showdown");
    assert.equal(view.winnerMessage, undefined);
    assert.deepEqual(
      contenders.map((seat) => [
        seat.player.name,
        seat.handRank,
        seat.lastAction,
        seat.stack,
      ]),
      [
        ["You", "Flush, A high", undefined, 9900],
        ["Charon", "Straight, J high", undefined, 9900],
      ],
    );
  });

  it("explains a wrong winner, and refuses a seat without a hand", () => {
    const rankings = findChapter("hand-rankings");
    const [flush, , split] = rankings.steps.flatMap((step, index) =>
      "winner" in step ? [index] : [],
    );
    /** @param {number} step @param {number | "split"} winner */
    const pick = (step, winner) =>
      answerStep(rankings, step, { action: "pickWinner", winner });

    assert.match(pick(flush, 3).line ?? "", /a flush ranks one place higher/);
    assert.match(
      pick(flush, "split").line ?? "",
      /flush ranks one place higher/,
    );
    assert.match(pick(split, 0).line ?? "", /the board itself is the straight/);
    assert.throws(() => pick(flush, 1), { status: 400 });
    assert.throws(() => answerStep(rankings, flush, { action: "next" }), {
      status: 400,
    });
  });

  it("takes any five cards as good as the learner's best hand, and explains a weaker five", () => {
    const rankings = findChapter("hand-rankings");
    const index = rankings.steps.findIndex(
      ({ entry }) => entry.kind === "bestHand",
    );
    /** @param {import("../../src/backend/poker/deck.js").Card[]} cards */
    const pick = (cards) =>
      answerStep(rankings, index, { action: "pickCards", cards });

    assert.equal(pick(["2h", "7h", "Kh", "4h", "Ah"]).correct, true);
    assert.match(
      pick(["Ah", "Kh", "7h", "2h", "Td"]).line ?? "",
      /Pick your five hearts/,
    );
    assert.throws(() => pick(["Ah", "Ah", "Kh", "7h", "2h"]), { status: 400 });
    assert.throws(() => pick(["Ah", "4h", "Kh", "7h"]), { status: 400 });
    assert.throws(() => pick(["Ah", "4h", "Kh", "7h", "Js"]), { status: 400 });
    assert.throws(() => answerStep(rankings, index, { action: "next" }), {
      status: 400,
    });
  });

  it("moves past the rankings step once the learner opens the rankings, not on Next", () => {
    const rankings = findChapter("hand-rankings");
    const index = rankings.steps.findIndex(
      ({ entry }) => entry.kind === "rankings",
    );

    assert.equal(
      answerStep(rankings, index, { action: "openRankings" }).correct,
      true,
    );
    assert.throws(() => answerStep(rankings, index, { action: "next" }), {
      status: 400,
    });
    assert.throws(() => answerStep(chapter, 0, { action: "openRankings" }), {
      status: 400,
    });
  });

  it("refuses a script that asks who wins before any showdown, or whose turn it is after the hand", () => {
    const hand =
      /** @type {NonNullable<(typeof HOW_A_HAND_WORKS.hands)[0]>} */ (
        HOW_A_HAND_WORKS.hands[0]
      );
    /** @param {typeof hand.entries} entries */
    const build = (entries) =>
      buildChapter({ slug: "wrong", hands: [{ ...hand, entries }] });

    assert.throws(
      () => build([{ kind: "winner", line: "Who wins?", wrong: "No." }]),
      /follows a showdown/,
    );
    assert.throws(
      () =>
        build([
          { kind: "skip", to: "showdown" },
          { kind: "nextToAct", line: "Whose turn?", wrong: "No." },
        ]),
      /waits for a turn/,
    );
    assert.throws(
      () =>
        build([
          { kind: "skip", to: "showdown" },
          { kind: "winner", line: "Side pot?", pot: 1, wrong: "No." },
        ]),
      /names one of the showdown's/,
    );
    assert.throws(
      () =>
        build([
          {
            kind: "minRaise",
            line: "Smallest raise?",
            choices: [bigBlinds(3), bigBlinds(4)],
            wrong: "No.",
          },
        ]),
      /offers the minimum raise/,
    );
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

  it("asks for the smallest raise among the amounts offered, and explains a wrong pick", () => {
    const noLimit = findChapter("no-limit-betting");
    const index = noLimit.steps.findIndex(
      ({ entry }) => entry.kind === "minRaise",
    );
    /** @param {number} amount */
    const pick = (amount) =>
      answerStep(noLimit, index, { action: "pickAmount", amount });

    assert.deepEqual(getStepView(noLimit, index).choices, [400, 600, 900]);
    assert.deepEqual(pick(400), {
      correct: false,
      line: "A raise adds at least my whole bet on top of it: 3 BB, and 3 more.",
    });
    assert.throws(() => pick(500), { status: 400 }, "not offered");
    assert.throws(() => answerStep(noLimit, index, { action: "next" }), {
      status: 400,
    });
    assert.equal(pick(600).correct, true);
  });

  it("asks whose turn it is on a table that does not show it, and explains a wrong pick", () => {
    const basics = findChapter("betting-basics");
    const index = basics.steps.findLastIndex(
      ({ entry }) => entry.kind === "nextToAct",
    );
    const { view } = getStepView(basics, index);

    assert.equal(view.hand.actingSeat, undefined);
    assert.deepEqual(
      view.seats.filter((seat) => !seat.empty && seat.isActing),
      [],
    );
    assert.deepEqual(
      answerStep(basics, index, { action: "pickPlayer", seat: 3 }),
      {
        correct: false,
        line: "After the flop, count clockwise from the button, your seat. Ada folded, so it's the next player still in.",
      },
    );
    assert.throws(
      () => answerStep(basics, index, { action: "pickPlayer", seat: 1 }),
      { status: 400 },
      "Ada folded",
    );
    assert.throws(() => answerStep(basics, index, { action: "next" }), {
      status: 400,
    });
    assert.equal(
      answerStep(basics, index, { action: "pickPlayer", seat: 2 }).correct,
      true,
    );
  });

  it("names the bet or raise to make, and explains another amount", () => {
    const basics = findChapter("betting-basics");
    const index = basics.steps.findIndex(
      ({ entry }) => entry.kind === "act" && entry.expect === "raise",
    );

    assert.equal(getStepView(basics, index).amount, 250);
    assert.equal(getStepView(basics, index - 1).amount, undefined);
    assert.deepEqual(
      answerStep(basics, index, { action: "raise", amount: 300 }),
      { correct: false, line: "Right move, but make it 2.5 BB this time." },
    );
    assert.equal(
      answerStep(basics, index, { action: "raise", amount: 250 }).correct,
      true,
    );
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
