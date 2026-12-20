import * as z from "zod";
import * as Game from "./poker/game.js";
import * as Seat from "./poker/seat.js";
import * as Betting from "./poker/betting.js";
import * as HandHistory from "./poker/hand-history/index.js";
import * as Showdown from "./poker/showdown.js";
import HandRankings from "./poker/hand-rankings.js";
import { Card as CardSchema } from "./poker/hand-history/ohh-values.js";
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
 * @typedef {{ target: "ownCards" | "board" | "pot" | "bets" | "handRank" } | { target: "seat", seat: SeatIndex } | { target: "action", action: TableActionName }} Focus
 *   What the coach points at while saying its line
 *
 * @typedef {{ kind: "say", line: string, focus?: Focus }} SayEntry
 * @typedef {{ kind: "rankings", line: string, focus?: Focus }} RankingsEntry
 *   The learner opens the hand rankings, by tapping their hand's name under
 *   the board, instead of Next
 * @typedef {{ kind: "act", line: string, focus?: Focus, expect: TableActionName, wrong?: Partial<Record<TableActionName, string>> }} ActEntry
 *   A line in a coach's `line` marks a term with **double asterisks**.
 * @typedef {{ kind: "bot", seat: SeatIndex } & ScriptAction} BotEntry
 * @typedef {{ kind: "winner", line: string, focus?: Focus, wrong: string }} WinnerEntry
 *   The learner taps the seat that wins the showdown just reached, or Split
 *   pot, as the cards turn over and before the pot is awarded. A wrong pick
 *   gets the `wrong` line.
 * @typedef {{ kind: "bestHand", line: string, focus?: Focus, wrong: string }} BestHandEntry
 *   The learner picks the five of their seven cards that make their best
 *   hand, or a hand as good. A worse five gets the `wrong` line.
 * @typedef {{ kind: "skip", to: "river" | "showdown" }} SkipEntry
 *   Everyone still in checks until the street, the learner too, unseen
 *
 * @typedef {object} HandScript
 * @property {import('./poker/game.js').Blinds} blinds
 * @property {SeatIndex} button
 * @property {({ player: Player, stack: Cents, cards: [Card, Card] } | undefined)[]} seats
 *   From seat 0 around, undefined for an empty seat
 * @property {Card[]} board - The five community cards, in the order they are dealt
 * @property {(SayEntry | RankingsEntry | ActEntry | BotEntry | WinnerEntry | BestHandEntry | SkipEntry)[]} entries
 *
 * @typedef {{ slug: string, hands: HandScript[] }} ChapterScript
 *   A chapter plays one hand after another, each on a fresh table
 *
 * @typedef {{ entry: SayEntry | RankingsEntry, lead: PlayerView[], view: PlayerView } | { entry: ActEntry, lead: PlayerView[], view: PlayerView, game: Game.Game } | { entry: WinnerEntry, lead: PlayerView[], view: PlayerView, winner: SeatIndex | "split" } | { entry: BestHandEntry, lead: PlayerView[], view: PlayerView, cards: Card[] }} ChapterStep
 *   An act step keeps its table, so answers are checked by the engine
 *   itself, a winner step the showdown's result, and a best hand step the
 *   learner's seven cards
 * @typedef {{ slug: string, steps: ChapterStep[] }} Chapter
 *
 * @typedef {object} StepView
 * @property {string} chapter
 * @property {number} index
 * @property {number} count
 * @property {"say" | "rankings" | "act" | "winner" | "bestHand"} kind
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
  z.object({ action: z.literal(["next", "openRankings"]) }),
  z.object({ action: z.literal(["check", "call", "fold", "allIn"]) }),
  z.object({ action: z.literal(["bet", "raise"]), amount: z.int().min(0) }),
  z.object({
    action: z.literal("pickWinner"),
    winner: z.union([z.int().min(0), z.literal("split")]),
  }),
  z.object({ action: z.literal("pickCards"), cards: z.array(CardSchema) }),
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
  /** @type {PlayerView | undefined} */
  let revealed;
  for (;;) {
    if (game.collectingBets === "queued") {
      if (game.hand.phase === "river") revealed = revealCards(game);
      finishRoundFromScript(game, board);
    } else if (Betting.isTurnPending(game)) openTurn(game);
    else break;
  }
  delete game.countdown;
  return revealed;
}

/**
 * The table as the cards turn over at showdown, before the pot is awarded:
 * the moment a learner works out who wins.
 * @param {Game.Game} game - At the end of the river's betting
 */
function revealCards(game) {
  const table = structuredClone(game);
  Showdown.showdown(table).next();
  // Each seat names its hand instead of its last action, as once it is over.
  for (const seat of table.seats) if (!seat.empty) delete seat.lastAction;
  return snapshot(table);
}

/**
 * @param {Game.Game} game - After a showdown
 * @returns {SeatIndex | "split"}
 */
function findWinner(game) {
  const winners = game.seats.flatMap((seat, index) =>
    !seat.empty && seat.winningCards ? [/** @type {SeatIndex} */ (index)] : [],
  );
  return winners.length === 1 ? /** @type {SeatIndex} */ (winners[0]) : "split";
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
 * Has everyone still in call what they owe, or check, up to a street or the
 * end of the hand, without the learner watching: the coach skips ahead.
 * @param {Game.Game} game
 * @param {SkipEntry["to"]} street
 * @param {Card[]} board
 * @returns {PlayerView | undefined} the cards turning over, at a showdown
 */
function skipTo(game, street, board) {
  /** @type {PlayerView | undefined} */
  let revealed;
  for (;;) {
    const acting = Betting.actingSeatIndex(game);
    if (acting === undefined || game.hand.phase === street) return revealed;
    const seat = Seat.occupiedAt(game.seats, acting);
    const action = Betting.getCallAmount(game, seat) > 0 ? "call" : "check";
    processPokerAction(game, seat.player, { action });
    revealed = settle(game, board) ?? revealed;
  }
}

/**
 * Plays a bot's action, or the one an act step expects of the learner.
 * @param {Game.Game} game
 * @param {ActEntry | BotEntry} entry
 * @param {Card[]} board
 * @returns {PlayerView | undefined} the cards turning over, at a showdown
 */
function play(game, entry, board) {
  const [player, action] =
    entry.kind === "bot"
      ? [Seat.occupiedAt(game.seats, entry.seat).player, entry]
      : [LEARNER, /** @type {ScriptAction} */ ({ action: entry.expect })];
  processPokerAction(game, player, toMessage(action, game.blinds.big));
  return settle(game, board);
}

/**
 * @param {Game.Game} game
 * @returns {Card[]} the learner's hole cards and the board
 */
function learnerCards(game) {
  const index = /** @type {SeatIndex} */ (
    Game.findPlayerSeatIndex(game, LEARNER)
  );
  return [...Seat.occupiedAt(game.seats, index).cards, ...game.board.cards];
}

/**
 * @param {HandScript} script
 * @returns {Game.Game} the hand dealt, the first player to act
 */
function deal(script) {
  const game = Game.create({
    kind: "bots",
    seats: script.seats.length,
    blinds: script.blinds,
  });
  for (const [index, seat] of script.seats.entries()) {
    if (seat) game.seats[index] = Seat.occupied(seat.player, seat.stack);
  }
  game.button = script.button;
  Game.startHand(game);
  delete game.handLog;
  for (const [index, seat] of script.seats.entries()) {
    if (!seat) continue;
    Seat.occupiedAt(game.seats, /** @type {SeatIndex} */ (index)).cards = [
      ...seat.cards,
    ];
  }
  settle(game, script.board);
  return game;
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
 * A step where the table waits for the learner: a line, the rankings, or a
 * pick.
 * @param {SayEntry | RankingsEntry | BestHandEntry | WinnerEntry} entry
 * @param {PlayerView[]} lead
 * @param {Game.Game} game
 * @param {PlayerView | undefined} revealed - The last showdown's cards turning over
 * @returns {ChapterStep}
 */
function pause(entry, lead, game, revealed) {
  if (entry.kind === "bestHand") {
    return { entry, lead, view: snapshot(game), cards: learnerCards(game) };
  }
  if (entry.kind === "winner") {
    if (!revealed) throw new Error("A winner step follows a showdown");
    return { entry, lead, view: revealed, winner: findWinner(game) };
  }
  return { entry, lead, view: snapshot(game) };
}

/**
 * @param {HandScript} script
 * @returns {ChapterStep[]}
 */
function playHand(script) {
  const game = deal(script);
  /** @type {ChapterStep[]} */
  const steps = [];
  /** @type {PlayerView[]} */
  let lead = [];
  /** @type {PlayerView | undefined} */
  let revealed;
  /** @param {ChapterStep} step */
  const stop = (step) => {
    steps.push(step);
    lead = [];
  };
  for (const entry of script.entries) {
    if (entry.kind === "skip") {
      revealed = skipTo(game, entry.to, script.board) ?? revealed;
    } else if (entry.kind === "act" || entry.kind === "bot") {
      if (entry.kind === "act") {
        stop({
          entry,
          lead,
          view: snapshot(game),
          game: structuredClone(game),
        });
      } else lead.push(snapshot(game));
      revealed = play(game, entry, script.board) ?? revealed;
    } else stop(pause(entry, lead, game, revealed));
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
 * @typedef {Extract<StepAnswerType, { action: TableActionName }>} TableAnswer
 * @param {StepAnswerType} answer
 * @returns {answer is TableAnswer}
 */
function isTableAction(answer) {
  return TABLE_ACTIONS.has(answer.action);
}

/**
 * Refuses an action the table would refuse, by trying it on a copy.
 * @param {Game.Game} game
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
 * @param {Extract<ChapterStep, { game: Game.Game }>} step
 * @param {StepAnswerType} answer
 * @returns {string | undefined} the coach's correction, for another action
 */
function checkAction(step, answer) {
  if (!isTableAction(answer)) throw wrongKindOfAnswer(answer);
  assertLegal(step.game, answer);
  if (answer.action === step.entry.expect) return;
  return step.entry.wrong?.[answer.action] ?? NOT_THIS_TIME;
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
  if (winner !== "split") assertShowsDown(step.view, winner);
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
 * Refuses a seat without a hand to compare: empty, or folded.
 * @param {PlayerView} view
 * @param {number} index
 */
function assertShowsDown(view, index) {
  const seat = view.seats[index];
  if (!seat || seat.empty || seat.folded) {
    throw new HttpError(400, "That seat has no hand at the showdown");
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
 * Moves past a step: a coach's line on _Next_, the hand rankings opened, an action at the table, which
 * must be the one the step teaches, the winner of a showdown, or the five
 * cards of the learner's best hand.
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
  else if (answer.action !== moveOn(step.entry))
    throw wrongKindOfAnswer(answer);
  if (correction) return { correct: false, line: correction };
  return index + 1 < chapter.steps.length
    ? { correct: true, next: getStepView(chapter, index + 1) }
    : { correct: true, finished: true };
}
