import * as z from "zod";
import * as Game from "./poker/game.js";
import * as Seat from "./poker/seat.js";
import * as Betting from "./poker/betting.js";
import * as HandHistory from "./poker/hand-history/index.js";
import playerView from "./poker/player-view.js";
import { finishCollectBets, openTurn } from "./poker/game-flow.js";
import { processPokerAction } from "./websocket-handler.js";
import { bigBlindsToCents } from "../shared/big-blinds.js";
import { HttpError } from "./http-error.js";

/**
 * A chapter is authored as a script of entries played on a real table: the
 * coach's lines, the learner's expected actions, and the bots' actions in
 * between, which the learner watches one at a time before the coach speaks.
 *
 * @typedef {import('./poker/types.js').Cents} Cents
 * @typedef {import('./poker/deck.js').Card} Card
 * @typedef {import('./poker/seat.js').Player} Player
 * @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex
 * @typedef {import('./poker/player-view.js').PlayerView} PlayerView
 * @typedef {import('../shared/big-blinds.js').BigBlinds} BigBlinds
 * @typedef {"check" | "call" | "fold" | "bet" | "raise" | "allIn"} TableActionName
 * @typedef {{ action: "check" | "call" | "fold" | "allIn" } | { action: "bet" | "raise", amount: BigBlinds }} ScriptAction
 *
 * @typedef {{ target: "ownCards" | "board" | "pot" | "bets" } | { target: "seat", seat: SeatIndex } | { target: "action", action: TableActionName }} Focus
 *   What the coach points at while saying its line
 *
 * @typedef {{ kind: "say", line: string, focus?: Focus }} SayEntry
 * @typedef {{ kind: "act", line: string, focus?: Focus, expect: TableActionName, wrong?: Partial<Record<TableActionName, string>> }} ActEntry
 *   A line in a coach's `line` marks a term with **double asterisks**.
 * @typedef {{ kind: "bot", seat: SeatIndex } & ScriptAction} BotEntry
 * @typedef {{ kind: "skip", to: "river" | "showdown" }} SkipEntry
 *   Everyone still in checks until the street, the learner too, unseen
 *
 * @typedef {object} HandScript
 * @property {import('./poker/game.js').Blinds} blinds
 * @property {SeatIndex} button
 * @property {{ player: Player, stack: Cents, cards: [Card, Card] }[]} seats
 * @property {Card[]} board - The five community cards, in the order they are dealt
 * @property {(SayEntry | ActEntry | BotEntry | SkipEntry)[]} entries
 *
 * @typedef {{ slug: string, hands: HandScript[] }} ChapterScript
 *   A chapter plays one hand after another, each on a fresh table
 *
 * @typedef {{ entry: SayEntry, lead: PlayerView[], view: PlayerView } | { entry: ActEntry, lead: PlayerView[], view: PlayerView, game: Game.Game }} ChapterStep
 *   An act step keeps its table, so answers are checked by the engine itself
 * @typedef {{ slug: string, steps: ChapterStep[] }} Chapter
 *
 * @typedef {object} StepView
 * @property {string} chapter
 * @property {number} index
 * @property {number} count
 * @property {"say" | "act"} kind
 * @property {string} line
 * @property {Focus} [focus]
 * @property {PlayerView[]} lead - The table as each bot is about to act, since the step before
 * @property {PlayerView} view
 *
 * @typedef {{ correct: false, line: string } | { correct: true, next: StepView } | { correct: true, finished: true }} AnswerResult
 */

/** The seat the learner takes in every chapter's view. */
export const LEARNER = /** @type {Player} */ ({ id: "learner", name: "You" });

const NOT_THIS_TIME =
  "That works at a real table, but this time try what I suggested.";

/** What a learner sends to move past a step. */
export const StepAnswer = z.discriminatedUnion("action", [
  z.object({ action: z.literal("next") }),
  z.object({ action: z.literal(["check", "call", "fold", "allIn"]) }),
  z.object({ action: z.literal(["bet", "raise"]), amount: z.int().min(0) }),
]);

/** @typedef {z.output<typeof StepAnswer>} StepAnswerType */

/**
 * Deals the next street from the script's board, in the script's order.
 * The engine draws from what is left of the deck, so the deck holds only
 * the street's cards when it deals.
 * @param {Game.Game} game
 * @param {Card[]} board
 */
function finishRoundFromScript(game, board) {
  const dealt = game.board.cards.length;
  game.deck = board.slice(dealt, dealt === 0 ? 3 : dealt + 1);
  finishCollectBets(game);
  game.board.cards = board.slice(0, game.board.cards.length);
}

/**
 * Plays out what the live table's tick would: bets are collected, streets
 * dealt and turns opened. A finished hand waits for no next one.
 * @param {Game.Game} game
 * @param {Card[]} board
 */
function settle(game, board) {
  for (;;) {
    if (game.collectingBets === "queued") finishRoundFromScript(game, board);
    else if (Betting.isTurnPending(game)) openTurn(game);
    else break;
  }
  delete game.countdown;
}

/**
 * Plays every check up to a street, or to the end of the hand, without the
 * learner watching: the coach skips ahead.
 * @param {Game.Game} game
 * @param {SkipEntry["to"]} street
 * @param {Card[]} board
 */
function skipTo(game, street, board) {
  for (;;) {
    const acting = Betting.actingSeatIndex(game);
    if (acting === undefined || game.hand.phase === street) return;
    const { player } = Seat.occupiedAt(game.seats, acting);
    processPokerAction(game, player, { action: "check" });
    settle(game, board);
  }
}

/**
 * @param {ScriptAction} action
 * @param {Cents} bigBlind
 * @returns {import('./websocket-handler.js').PlayerActionMessage}
 */
function toMessage(action, bigBlind) {
  return action.action === "bet" || action.action === "raise"
    ? {
        action: action.action,
        amount: bigBlindsToCents(action.amount, bigBlind),
      }
    : { action: action.action };
}

/**
 * @param {Game.Game} game
 * @returns {PlayerView}
 */
function snapshot(game) {
  return structuredClone(playerView(game, LEARNER));
}

/**
 * Runs the script on real tables and keeps what the learner sees at each
 * step, so a lesson's pots and legal actions are the engine's own.
 * @param {ChapterScript} script
 * @returns {Chapter}
 */
export function buildChapter(script) {
  return { slug: script.slug, steps: script.hands.flatMap(playHand) };
}

/**
 * @param {HandScript} script
 * @returns {ChapterStep[]}
 */
function playHand(script) {
  const game = Game.create({
    kind: "bots",
    seats: script.seats.length,
    blinds: script.blinds,
  });
  for (const [index, { player, stack }] of script.seats.entries()) {
    game.seats[index] = Seat.occupied(player, stack);
  }
  game.button = script.button;
  Game.startHand(game);
  delete game.handLog;
  for (const [index, { cards }] of script.seats.entries()) {
    Seat.occupiedAt(game.seats, /** @type {SeatIndex} */ (index)).cards = [
      ...cards,
    ];
  }
  settle(game, script.board);

  /** @type {ChapterStep[]} */
  const steps = [];
  /** @type {PlayerView[]} */
  let lead = [];
  for (const entry of script.entries) {
    if (entry.kind === "skip") {
      skipTo(game, entry.to, script.board);
      continue;
    }
    if (entry.kind === "say") {
      steps.push({ entry, lead, view: snapshot(game) });
      lead = [];
      continue;
    }
    if (entry.kind === "act") {
      const view = snapshot(game);
      steps.push({ entry, lead, view, game: structuredClone(game) });
      lead = [];
    } else lead.push(snapshot(game));
    const player =
      entry.kind === "bot"
        ? Seat.occupiedAt(game.seats, entry.seat).player
        : LEARNER;
    const action =
      entry.kind === "bot"
        ? entry
        : /** @type {ScriptAction} */ ({ action: entry.expect });
    processPokerAction(game, player, toMessage(action, game.blinds.big));
    settle(game, script.board);
  }
  HandHistory.clearRecorder(game.id);
  return steps;
}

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
  const { kind, line, focus } = step.entry;
  return {
    chapter: chapter.slug,
    index,
    count: chapter.steps.length,
    kind,
    line,
    ...(focus ? { focus } : {}),
    lead: step.lead,
    view: step.view,
  };
}

/** @param {StepAnswerType} answer */
function wrongKindOfAnswer(answer) {
  return new HttpError(400, `${answer.action} does not answer this step`);
}

/**
 * Refuses an action the table would refuse, by trying it on a copy.
 * @param {Game.Game} game
 * @param {Exclude<StepAnswerType, { action: "next" }>} answer
 */
function assertLegal(game, answer) {
  try {
    processPokerAction(structuredClone(game), LEARNER, answer);
  } catch {
    throw new HttpError(400, `${answer.action} is not possible here`);
  }
}

/**
 * Moves past a step: a coach's line on _Next_, or an action at the table,
 * which must be the one the step teaches.
 * @param {Chapter} chapter
 * @param {number} index
 * @param {StepAnswerType} answer
 * @returns {AnswerResult}
 */
export function answerStep(chapter, index, answer) {
  const step = findStep(chapter, index);
  if ("game" in step) {
    if (answer.action === "next") throw wrongKindOfAnswer(answer);
    assertLegal(step.game, answer);
    if (answer.action !== step.entry.expect) {
      return {
        correct: false,
        line: step.entry.wrong?.[answer.action] ?? NOT_THIS_TIME,
      };
    }
  } else if (answer.action !== "next") throw wrongKindOfAnswer(answer);
  return index + 1 < chapter.steps.length
    ? { correct: true, next: getStepView(chapter, index + 1) }
    : { correct: true, finished: true };
}
