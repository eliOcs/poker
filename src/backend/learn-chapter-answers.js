import * as z from "zod";
import HandRankings from "./poker/hand-rankings.js";
import { findPlayerSeatIndex } from "./poker/game.js";
import * as Seat from "./poker/seat.js";
import { Card as CardSchema } from "./poker/hand-history/ohh-values.js";
import { processPokerAction } from "./websocket-handler.js";
import { HttpError } from "./http-error.js";
import { LEARNER } from "./learn-chapter.js";
import { bigBlindsToCents } from "../shared/big-blinds.js";

/**
 * A learner moves through a chapter one step at a time: each step is shown
 * as the learner sees it, and answered with what the step asks for.
 *
 * @typedef {import('./poker/deck.js').Card} Card
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/types.js').Cents} Cents
 * @typedef {import('./poker/player-view.js').PlayerView} PlayerView
 * @typedef {import('./learn-chapter.js').Chapter} Chapter
 * @typedef {import('./learn-chapter.js').ChapterStep} ChapterStep
 * @typedef {import('./learn-chapter.js').Focus} Focus
 * @typedef {import('./learn-chapter.js').SayEntry} SayEntry
 * @typedef {import('./learn-chapter.js').RankingsEntry} RankingsEntry
 * @typedef {import('./learn-chapter.js').TableActionName} TableActionName
 *
 * @typedef {Focus | { target: "action", action: TableActionName }} StepFocus
 *   What the coach points at: in an act step, the action it asks for
 *
 * @typedef {object} StepView
 * @property {string} chapter
 * @property {number} index
 * @property {number} count
 * @property {"say" | "rankings" | "act" | "winner" | "nextToAct" | "minRaise" | "bestHand"} kind
 * @property {string} line
 * @property {StepFocus} [focus]
 * @property {Cents} [amount] - The bet or raise the coach names, to the chip
 * @property {Cents[]} [choices] - The amounts to pick the smallest raise from
 * @property {PlayerView[]} lead - The table as each bot is about to act, since the step before
 * @property {PlayerView} view
 *
 * @typedef {{ correct: false, line: string } | { correct: true, next: StepView } | { correct: true, finished: true }} AnswerResult
 */

const NOT_THIS_TIME =
  "That works at a real table, but this time try what I suggested.";

/** What a learner sends to move past a step. */
export const StepAnswer = z.discriminatedUnion("action", [
  z.object({ action: z.literal(["next", "openRankings"]) }),
  z.object({ action: z.literal(["check", "call", "fold", "allIn"]) }),
  z.object({ action: z.literal(["bet", "raise"]), amount: z.int().min(0) }),
  z.object({
    action: z.literal("pickWinner"),
    winner: z.union([z.int().min(0), z.literal("split")]),
  }),
  z.object({ action: z.literal("pickCards"), cards: z.array(CardSchema) }),
  z.object({ action: z.literal("pickPlayer"), seat: z.int().min(0) }),
  z.object({ action: z.literal("pickAmount"), amount: z.int().min(0) }),
]);

/** @type {ReadonlySet<StepAnswerType["action"]>} */
const TABLE_ACTIONS = new Set([
  "check",
  "call",
  "fold",
  "bet",
  "raise",
  "allIn",
]);

/** @typedef {z.output<typeof StepAnswer>} StepAnswerType */

/**
 * @param {Chapter} chapter
 * @param {number} index
 * @returns {ChapterStep}
 */
function findStep(chapter, index) {
  const step = chapter.steps[index];
  if (!step) throw new HttpError(404, "No such step");
  return step;
}

/**
 * @param {Chapter} chapter
 * @param {number} index
 * @returns {StepView}
 */
export function getStepView(chapter, index) {
  const step = findStep(chapter, index);
  const { kind, line } = step.entry;
  const focus = findFocus(step.entry);
  return {
    chapter: chapter.slug,
    index,
    count: chapter.steps.length,
    kind,
    line,
    ...(focus ? { focus } : {}),
    ...amounts(step),
    lead: step.lead,
    view: step.view,
  };
}

/**
 * @param {ChapterStep["entry"]} entry
 * @returns {StepFocus | undefined}
 */
function findFocus(entry) {
  return entry.kind === "act"
    ? { target: "action", action: entry.expect }
    : entry.focus;
}

/**
 * The amounts a step names: the bet or raise the coach asks for, all the
 * learner's chips for an all-in, or the choices of a minimum raise.
 * @param {ChapterStep} step
 * @returns {Pick<StepView, "amount" | "choices">}
 */
function amounts(step) {
  const { entry } = step;
  const bigBlind = step.view.blinds.big;
  if ("amount" in entry)
    return { amount: bigBlindsToCents(entry.amount, bigBlind) };
  if ("game" in step) {
    return step.entry.expect === "allIn" ? { amount: allIn(step.game) } : {};
  }
  if (entry.kind !== "minRaise") return {};
  return {
    choices: entry.choices.map((choice) => bigBlindsToCents(choice, bigBlind)),
  };
}

/**
 * @param {Game} game
 * @returns {Cents} the learner's bet once all their chips are in
 */
function allIn(game) {
  const index = /** @type {import('./poker/seat-index.js').SeatIndex} */ (
    findPlayerSeatIndex(game, LEARNER)
  );
  const seat = Seat.occupiedAt(game.seats, index);
  return seat.bet + seat.stack;
}

/** @param {StepAnswerType} answer */
function wrongKindOfAnswer(answer) {
  return new HttpError(400, `${answer.action} does not answer this step`);
}

/**
 * @typedef {Extract<StepAnswerType, { action: TableActionName }>} TableAnswer
 * @param {StepAnswerType} answer
 * @returns {answer is TableAnswer}
 */
function isTableAction(answer) {
  return TABLE_ACTIONS.has(answer.action);
}

/**
 * Refuses an action the table would refuse, by trying it on a copy.
 * @param {Game} game
 * @param {TableAnswer} answer
 */
function assertLegal(game, answer) {
  try {
    processPokerAction(structuredClone(game), LEARNER, answer);
  } catch {
    throw new HttpError(400, `${answer.action} is not possible here`);
  }
}

/**
 * @param {Extract<ChapterStep, { game: Game }>} step
 * @param {StepAnswerType} answer
 * @returns {string | undefined} the coach's correction, for another action
 */
function checkAction(step, answer) {
  if (!isTableAction(answer)) throw wrongKindOfAnswer(answer);
  assertLegal(step.game, answer);
  if (answer.action !== step.entry.expect) {
    return step.entry.wrong?.[answer.action] ?? NOT_THIS_TIME;
  }
  return checkAmount(step, answer);
}

/**
 * @param {Extract<ChapterStep, { game: Game }>} step
 * @param {TableAnswer} answer - The expected action
 * @returns {string | undefined} the coach's correction, for another amount
 */
function checkAmount({ entry, game }, answer) {
  if (!("amount" in entry)) return;
  const { amount } = /** @type {Extract<TableAnswer, { amount: number }>} */ (
    answer
  );
  if (amount === bigBlindsToCents(entry.amount, game.blinds.big)) return;
  return `Right move, but make it ${entry.amount} BB this time.`;
}

/**
 * @param {Extract<ChapterStep, { winner: unknown }>} step
 * @param {StepAnswerType} answer
 * @returns {string | undefined} the coach's correction, for a wrong pick
 */
function checkWinner(step, answer) {
  if (answer.action !== "pickWinner") throw wrongKindOfAnswer(answer);
  const { winner } = answer;
  if (winner === step.winner) return;
  if (winner !== "split") assertInHand(step.view, winner);
  return step.entry.wrong;
}

/**
 * @param {Extract<ChapterStep, { cards: Card[] }>} step
 * @param {StepAnswerType} answer
 * @returns {string | undefined} the coach's correction, for a weaker five
 */
function checkBestHand(step, answer) {
  if (answer.action !== "pickCards") throw wrongKindOfAnswer(answer);
  const picked = new Set(answer.cards);
  if (
    picked.size !== 5 ||
    !answer.cards.every((card) => step.cards.includes(card))
  ) {
    throw new HttpError(400, "Pick five different cards of your seven");
  }
  const best = HandRankings.bestCombination(step.cards).hand;
  const hand = HandRankings.calculate(answer.cards);
  return HandRankings.compare(hand, best) === 0 ? undefined : step.entry.wrong;
}

/**
 * @param {Extract<ChapterStep, { acting: unknown }>} step
 * @param {StepAnswerType} answer
 * @returns {string | undefined} the coach's correction, for a wrong pick
 */
function checkNextToAct(step, answer) {
  if (answer.action !== "pickPlayer") throw wrongKindOfAnswer(answer);
  if (answer.seat === step.acting) return;
  assertInHand(step.view, answer.seat);
  return step.entry.wrong;
}

/**
 * @param {Extract<ChapterStep, { minimum: unknown }>} step
 * @param {StepAnswerType} answer
 * @returns {string | undefined} the coach's correction, for a wrong pick
 */
function checkMinRaise(step, answer) {
  if (answer.action !== "pickAmount") throw wrongKindOfAnswer(answer);
  if (answer.amount === step.minimum) return;
  const { choices } = amounts(step);
  if (!choices?.includes(answer.amount)) {
    throw new HttpError(400, "That amount is not offered");
  }
  return step.entry.wrong;
}

/**
 * Refuses a seat without a hand: empty, or folded.
 * @param {PlayerView} view
 * @param {number} index
 */
function assertInHand(view, index) {
  const seat = view.seats[index];
  if (!seat || seat.empty || seat.folded) {
    throw new HttpError(400, "That seat has no hand");
  }
}

/**
 * @param {SayEntry | RankingsEntry} entry
 * @returns {StepAnswerType["action"]} what moves past a step that asks nothing
 */
function moveOn(entry) {
  return entry.kind === "rankings" ? "openRankings" : "next";
}

/**
 * Moves past a step: a coach's line on _Next_, the hand rankings opened, an
 * action at the table, which must be the one the step teaches, the winner of
 * a showdown, the player whose turn it is, the smallest raise allowed, or the
 * five cards of the learner's best hand.
 * @param {Chapter} chapter
 * @param {number} index
 * @param {StepAnswerType} answer
 * @returns {AnswerResult}
 */
export function answerStep(chapter, index, answer) {
  const step = findStep(chapter, index);
  /** @type {string | undefined} */
  let correction;
  if ("game" in step) correction = checkAction(step, answer);
  else if ("winner" in step) correction = checkWinner(step, answer);
  else if ("cards" in step) correction = checkBestHand(step, answer);
  else if ("acting" in step) correction = checkNextToAct(step, answer);
  else if ("minimum" in step) correction = checkMinRaise(step, answer);
  else if (answer.action !== moveOn(step.entry))
    throw wrongKindOfAnswer(answer);
  if (correction) return { correct: false, line: correction };
  return index + 1 < chapter.steps.length
    ? { correct: true, next: getStepView(chapter, index + 1) }
    : { correct: true, finished: true };
}
