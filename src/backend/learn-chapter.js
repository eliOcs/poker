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
 * between, which the learner sees only through their effect on the table.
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
 * @typedef {{ target: "ownCards" | "board" | "pot" } | { target: "seat", seat: SeatIndex } | { target: "action", action: TableActionName }} Focus
 *   What the coach points at while saying its line
 *
 * @typedef {{ kind: "say", line: string, focus?: Focus }} SayEntry
 * @typedef {{ kind: "act", line: string, focus?: Focus, expect: TableActionName }} ActEntry
 *   A line in a coach's `line` marks a term with **double asterisks**.
 * @typedef {{ kind: "bot", seat: SeatIndex } & ScriptAction} BotEntry
 *
 * @typedef {object} ChapterScript
 * @property {string} slug
 * @property {import('./poker/game.js').Blinds} blinds
 * @property {SeatIndex} button
 * @property {{ player: Player, stack: Cents, cards: [Card, Card] }[]} seats
 * @property {Card[]} board - The five community cards, in the order they are dealt
 * @property {(SayEntry | ActEntry | BotEntry)[]} entries
 *
 * @typedef {{ entry: SayEntry | ActEntry, view: PlayerView }} ChapterStep
 * @typedef {{ slug: string, steps: ChapterStep[] }} Chapter
 *
 * @typedef {object} StepView
 * @property {string} chapter
 * @property {number} index
 * @property {number} count
 * @property {"say" | "act"} kind
 * @property {string} line
 * @property {Focus} [focus]
 * @property {PlayerView} view
 */

/** The seat the learner takes in every chapter's view. */
export const LEARNER = /** @type {Player} */ ({ id: "learner", name: "You" });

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
 * Runs the script on a real table and keeps what the learner sees at each
 * step, so a lesson's pots and legal actions are the engine's own.
 * @param {ChapterScript} script
 * @returns {Chapter}
 */
export function buildChapter(script) {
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
  for (const entry of script.entries) {
    if (entry.kind !== "bot") steps.push({ entry, view: snapshot(game) });
    if (entry.kind === "say") continue;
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
  return { slug: script.slug, steps };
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
    view: step.view,
  };
}
