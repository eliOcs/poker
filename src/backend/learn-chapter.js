import * as Game from "./poker/game.js";
import * as Seat from "./poker/seat.js";
import * as Betting from "./poker/betting.js";
import * as HandHistory from "./poker/hand-history/index.js";
import * as Showdown from "./poker/showdown.js";
import playerView from "./poker/player-view.js";
import {
  announcePot,
  dealRunoutStreet,
  finishCollectBets,
  openTurn,
} from "./poker/game-flow.js";
import { processPokerAction } from "./websocket-handler.js";
import { bigBlindsToCents } from "../shared/big-blinds.js";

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
 * @typedef {{ kind: "say", line: string, focus?: Focus, pot?: number }} SayEntry
 *   With `pot`, counted as in a winner step, the table shows that pot being
 *   won at the showdown just reached, instead of the hand's end
 * @typedef {{ kind: "rankings", line: string, focus?: Focus }} RankingsEntry
 *   The learner opens the hand rankings, by tapping their hand's name under
 *   the board, instead of Next
 * @typedef {{ kind: "act", line: string, focus?: Focus, wrong?: Partial<Record<TableActionName, string>> } & ({ expect: "check" | "call" | "fold" | "allIn" } | { expect: "bet" | "raise", amount: BigBlinds })} ActEntry
 *   A line in a coach's `line` marks a term with **double asterisks**. A bet
 *   or raise names its amount, which the learner must match.
 * @typedef {{ kind: "bot", seat: SeatIndex } & ScriptAction} BotEntry
 * @typedef {{ kind: "winner", line: string, focus?: Focus, pot?: number, wrong: string }} WinnerEntry
 *   The learner taps the seat that wins the showdown just reached, or Split
 *   pot, as the cards turn over and before the pot is awarded: the main pot,
 *   or with `pot` a side pot, counted from 1. A wrong pick gets the `wrong`
 *   line.
 * @typedef {{ kind: "nextToAct", line: string, focus?: Focus, wrong: string }} NextToActEntry
 *   The learner picks the player whose turn it is, among those still in,
 *   on a table that does not show whose turn it is. A wrong pick gets the
 *   `wrong` line.
 * @typedef {{ kind: "minRaise", line: string, focus?: Focus, choices: BigBlinds[], wrong: string }} MinRaiseEntry
 *   The learner picks the smallest raise the table allows now, as a total,
 *   among the choices. A wrong pick gets the `wrong` line.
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
 * @property {(SayEntry | RankingsEntry | ActEntry | BotEntry | WinnerEntry | NextToActEntry | MinRaiseEntry | BestHandEntry | SkipEntry)[]} entries
 *
 * @typedef {{ slug: string, hands: HandScript[] }} ChapterScript
 *   A chapter plays one hand after another, each on a fresh table
 *
 * @typedef {{ entry: SayEntry | RankingsEntry, lead: PlayerView[], view: PlayerView } | { entry: ActEntry, lead: PlayerView[], view: PlayerView, game: Game.Game } | { entry: WinnerEntry, lead: PlayerView[], view: PlayerView, winner: SeatIndex | "split" } | { entry: NextToActEntry, lead: PlayerView[], view: PlayerView, acting: SeatIndex } | { entry: MinRaiseEntry, lead: PlayerView[], view: PlayerView, minimum: Cents } | { entry: BestHandEntry, lead: PlayerView[], view: PlayerView, cards: Card[] }} ChapterStep
 *   An act step keeps its table, so answers are checked by the engine
 *   itself, a winner step the showdown's result, and a best hand step the
 *   learner's seven cards
 * @typedef {{ slug: string, steps: ChapterStep[] }} Chapter
 * @typedef {{ winner: SeatIndex | "split", asked: PlayerView, won: PlayerView }} RevealedPot
 *   The table before a pot is awarded, with the pots before it paid out, and
 *   as its winner is announced
 * @typedef {RevealedPot[]} Revealed
 *   The pots of a showdown, the main pot first
 */

/** The seat the learner takes in every chapter's view. */
export const LEARNER = /** @type {Player} */ ({ id: "learner", name: "You" });

/**
 * Deals the next street from the script's board, in the script's order:
 * after a round of betting, or as the board runs out once everyone is
 * all-in. The engine draws from what is left of the deck, so the deck holds
 * only the street's cards when it deals.
 * @param {Game.Game} game
 * @param {Card[]} board
 * @param {(game: Game.Game) => unknown} deal
 */
function dealFromScript(game, board, deal) {
  const dealt = game.board.cards.length;
  game.deck = board.slice(dealt, dealt === 0 ? 3 : dealt + 1);
  deal(game);
  game.board.cards = board.slice(0, game.board.cards.length);
}

/**
 * What the table deals next, if anything: the street after a round of
 * betting, or the next card of a board running out.
 * @param {Game.Game} game
 * @returns {((game: Game.Game) => unknown) | undefined}
 */
function pendingDeal(game) {
  if (game.collectingBets === "queued") return finishCollectBets;
  return game.runout ? dealRunoutStreet : undefined;
}

/**
 * Plays out what the live table's tick would: bets are collected, streets
 * dealt, the board run out and turns opened. A finished hand waits for no
 * next one.
 * @param {Game.Game} game
 * @param {Card[]} board
 */
function settle(game, board) {
  /** @type {Revealed | undefined} */
  let revealed;
  for (;;) {
    const deal = pendingDeal(game);
    if (deal) {
      if (game.hand.phase === "river") revealed = revealCards(game);
      dealFromScript(game, board, deal);
    } else if (Betting.isTurnPending(game)) openTurn(game);
    else break;
  }
  delete game.countdown;
  return revealed;
}

/**
 * The table as a pot is won: its winners and their hands light up, and the
 * board announces them.
 * @param {PlayerView} asked
 * @param {Game.Game} table - After the showdown
 * @param {import('./poker/showdown.js').PotResult} pot
 * @returns {PlayerView}
 */
function showWon(asked, table, pot) {
  const view = structuredClone(asked);
  for (const { seat, amount } of pot.awards) {
    Object.assign(/** @type {object} */ (view.seats[seat]), {
      handResult: amount,
      winningCards: Seat.occupiedAt(table.seats, seat).winningCards,
    });
  }
  view.winnerMessage = announcePot(table, pot);
  return view;
}

/**
 * The table once a pot is paid out, its chips in the winners' stacks. The
 * pot stays as an empty one, so a side pot is still the second.
 * @param {PlayerView} asked
 * @param {import('./poker/showdown.js').PotResult} pot
 * @param {number} index
 * @returns {PlayerView}
 */
function payOut(asked, pot, index) {
  const view = structuredClone(asked);
  for (const { seat, amount } of pot.awards) {
    const winner =
      /** @type {Extract<PlayerView["seats"][number], { empty: false }>} */ (
        view.seats[seat]
      );
    winner.stack += amount;
    winner.allIn = false;
  }
  view.hand.pots[index] = 0;
  return view;
}

/**
 * The table as the cards turn over at showdown, before the pots are awarded:
 * the moment a learner works out who wins. The showdown then plays out on a
 * copy, and its pots are won one at a time.
 * @param {Game.Game} game - At the end of the river's betting
 * @returns {Revealed}
 */
function revealCards(game) {
  const table = structuredClone(game);
  const showdown = Showdown.showdown(table);
  showdown.next();
  // Each seat names its hand instead of its last action, as once it is over.
  for (const seat of table.seats) if (!seat.empty) delete seat.lastAction;
  let asked = snapshot(table);
  let result = showdown.next();
  while (!result.done) result = showdown.next();
  // Chips a bet returned for want of a caller make no pot anyone wins.
  const pots = result.value.filter((pot) => pot.winningCards);
  return pots.map((pot, index) => {
    const [winner] = pot.winners;
    const revealed = {
      winner:
        pot.winners.length === 1
          ? /** @type {SeatIndex} */ (winner)
          : /** @type {const} */ ("split"),
      asked,
      won: showWon(asked, table, pot),
    };
    asked = payOut(asked, pot, index);
    return revealed;
  });
}

/**
 * @param {Revealed | undefined} revealed
 * @param {number} pot
 * @returns {RevealedPot}
 */
function findPot(revealed, pot) {
  if (!revealed) throw new Error("A step about a pot follows a showdown");
  const found = revealed[pot];
  if (!found) throw new Error("A step about a pot names one of the showdown's");
  return found;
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
 * @returns {Revealed | undefined} the cards turning over, at a showdown
 */
function skipTo(game, street, board) {
  /** @type {Revealed | undefined} */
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
 * @param {ActEntry} entry
 * @returns {ScriptAction}
 */
function expectedAction(entry) {
  return "amount" in entry
    ? { action: entry.expect, amount: entry.amount }
    : { action: entry.expect };
}

/**
 * Plays a bot's action, or the one an act step expects of the learner.
 * @param {Game.Game} game
 * @param {ActEntry | BotEntry} entry
 * @param {Card[]} board
 * @returns {Revealed | undefined} the cards turning over, at a showdown
 */
function play(game, entry, board) {
  const [player, action] =
    entry.kind === "bot"
      ? [Seat.occupiedAt(game.seats, entry.seat).player, entry]
      : [LEARNER, expectedAction(entry)];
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
 * The table without its turn marker, for the learner to work out whose turn
 * it is.
 * @param {PlayerView} view
 */
function hideTurn(view) {
  for (const seat of view.seats) if (!seat.empty) seat.isActing = false;
  delete view.hand.actingSeat;
  return view;
}

/**
 * The smallest raise the table allows, which a minimum raise step must offer.
 * @param {Game.Game} game
 * @param {MinRaiseEntry} entry
 * @returns {Cents}
 */
function offeredMinimum(game, entry) {
  const minimum = Betting.getMinRaise(game);
  const offered = entry.choices.map((choice) =>
    bigBlindsToCents(choice, game.blinds.big),
  );
  if (!offered.includes(minimum)) {
    throw new Error("A minimum raise step offers the minimum raise");
  }
  return minimum;
}

/**
 * A step where the table waits for the learner: a line, the rankings, or a
 * pick.
 * @param {SayEntry | RankingsEntry | BestHandEntry | WinnerEntry | NextToActEntry | MinRaiseEntry} entry
 * @param {PlayerView[]} lead
 * @param {Game.Game} game
 * @param {Revealed | undefined} revealed - The last showdown's cards turning over
 * @returns {ChapterStep}
 */
function pause(entry, lead, game, revealed) {
  if (entry.kind === "bestHand") {
    return { entry, lead, view: snapshot(game), cards: learnerCards(game) };
  }
  if (entry.kind === "nextToAct") {
    const acting = Betting.actingSeatIndex(game);
    if (acting === undefined)
      throw new Error("A next to act step waits for a turn");
    return { entry, lead, view: hideTurn(snapshot(game)), acting };
  }
  if (entry.kind === "minRaise") {
    return {
      entry,
      lead,
      view: snapshot(game),
      minimum: offeredMinimum(game, entry),
    };
  }
  if (entry.kind === "winner") {
    const { asked, winner } = findPot(revealed, entry.pot ?? 0);
    return { entry, lead, view: asked, winner };
  }
  if (entry.kind === "say" && entry.pot !== undefined) {
    return { entry, lead, view: findPot(revealed, entry.pot).won };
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
  /** @type {Revealed | undefined} */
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
