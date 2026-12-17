/* eslint-disable no-restricted-syntax -- OHH requires explicit null for selected absent fields. */
import HandRankings from "../hand-rankings.js";
import { writeHandToFile } from "./io.js";
import { toDollars } from "./to-cents.js";
import * as Tournament from "../../../shared/tournament.js";
import { ticksToSeconds } from "../../../shared/duration.js";
import { FIRST_SEAT, seatIndex } from "../seat-index.js";
import * as Seat from "../seat.js";

// Re-export from io.js (only non-currency-conversion functions)
export { getHand, getAllHands } from "./io.js";

// Re-export types and functions from view.js
// All currency values in these exports are in Cents
export { filterHandForPlayer, getHandSummary, getHandView } from "./view.js";
export { getHandReplay } from "./replay.js";

/**
 * Re-export types for external use
 * @typedef {import('./view.js').FilteredHand} FilteredHand
 * @typedef {import('./view.js').HandSummary} HandSummary
 * @typedef {import('./view.js').HistoryView} HistoryView
 * @typedef {import('./view.js').HistoryViewSeat} HistoryViewSeat
 * @typedef {import('./replay.js').HandReplay} HandReplay
 */

/**
 * @typedef {import('../types.js').Cents} Cents
 * @typedef {import('../../id.js').Id} Id
 * @typedef {import('../game.js').Game} Game
 * @typedef {import('../deck.js').Card} Card
 * @typedef {import('../showdown.js').PotResult} PotResult
 */

/**
 * @typedef {object} OHHAction
 * @property {number} action_number
 * @property {string} player_id
 * @property {string} action
 * @property {number} [amount]
 * @property {boolean} [is_allin]
 * @property {import('../deck.js').Card[]} [cards]
 * @property {Street} [street] - Internal use only, stripped before saving
 */

/**
 * @typedef {import('./replay.js').ReplayStreet} Street
 */

/**
 * @typedef {object} OHHRound
 * @property {number} id
 * @property {Street} street
 * @property {import('../deck.js').Card[]} [cards]
 * @property {OHHAction[]} actions
 */

/**
 * @typedef {object} OHHTournamentInfo
 * @property {string} tournament_number
 * @property {string} name
 * @property {string} start_date_utc
 * @property {string} currency
 * @property {number} buyin_amount
 * @property {number} fee_amount
 * @property {number} initial_stack
 * @property {"STT"|"MTT"} type
 * @property {string[]} flags
 * @property {{ type: string, round_time: import('../../../shared/duration.js').Seconds }} speed
 */

/**
 * @typedef {object} OHHHand
 * @property {string} spec_version
 * @property {string} site_name
 * @property {string} game_number
 * @property {string} start_date_utc
 * @property {string} game_type
 * @property {{ bet_type: string }} bet_limit
 * @property {string} [table_name]
 * @property {string} [table_handle]
 * @property {number} table_size
 * @property {import('../seat-index.js').SeatIndex} dealer_seat
 * @property {number} small_blind_amount
 * @property {number} big_blind_amount
 * @property {number} ante_amount
 * @property {Array<{ id: string, seat: import('../seat-index.js').SeatIndex, name: string|null, starting_stack: number, is_sitting_out?: boolean }>} players
 * @property {OHHRound[]} rounds
 * @property {Array<{ number: number, amount: number, winning_hand: string|null, winning_cards?: import("../deck.js").Card[], player_wins: Array<{ player_id: string, win_amount: number, contributed_rake: number }> }>} pots
 * @property {boolean} [tournament] - True if this is a tournament hand
 * @property {OHHTournamentInfo} [tournament_info] - Tournament metadata (only for tournaments)
 */

/**
 * @typedef {object} TournamentRecordInfoBase
 * @property {string} tournamentId
 * @property {string} name
 * @property {string} [startTime]
 * @property {number} initialStack
 * @property {number} level
 * @property {Cents} buyIn
 * @property {import('../../../shared/duration.js').Minutes} durationMinutes
 * @property {import('../../../shared/duration.js').Ticks} levelDurationTicks
 * @property {import('../../../shared/tournament.js').TournamentSpeed} speed
 */

/**
 * @typedef {TournamentRecordInfoBase & { kind: "sitngo" }} SitAndGoRecordInfo
 * @typedef {TournamentRecordInfoBase & { kind: "mtt" }} MttRecordInfo
 * @typedef {SitAndGoRecordInfo|MttRecordInfo} TournamentRecordInfo
 */

/**
 * @typedef {object} Recorder
 * @property {string} gameId
 * @property {OHHAction[]} actions
 * @property {number} actionCounter
 * @property {Street} currentStreet
 * @property {string} [startTime]
 * @property {string} tableName
 * @property {string} tableHandle
 * @property {Array<{ id: string, seat: import('../seat-index.js').SeatIndex, name: string|null, starting_stack: Cents, is_sitting_out: boolean }>} players
 * @property {import('../seat-index.js').SeatIndex} dealerSeat
 * @property {{ ante: Cents, small: Cents, big: Cents }} blinds
 * @property {Map<Street, Card[]>} boardByStreet
 * @property {TournamentRecordInfo} [tournament]
 */

/** @type {Map<string, Recorder>} */
const recorders = new Map();
const VOLUNTARY_ACTIONS = new Set(["Check", "Call", "Bet", "Raise"]);

/** @param {string} gameId @param {string} playerId */
export function hasVoluntaryAction(gameId, playerId) {
  const rec = recorders.get(gameId);
  return Boolean(
    rec?.players.length &&
    rec.actions.some(
      (a) => a.player_id === playerId && VOLUNTARY_ACTIONS.has(a.action),
    ),
  );
}

/**
 * Gets or creates a recorder for a game
 * @param {string} gameId
 * @returns {Recorder}
 */
export function getRecorder(gameId) {
  let recorder = recorders.get(gameId);
  if (!recorder) {
    recorder = {
      gameId,
      actions: [],
      actionCounter: 0,
      currentStreet: "Preflop",
      tableName: gameId,
      tableHandle: gameId,
      players: [],
      dealerSeat: FIRST_SEAT,
      blinds: { ante: 0, small: 0, big: 0 },
      boardByStreet: new Map(),
    };
    recorders.set(gameId, recorder);
  }
  return recorder;
}

/**
 * @param {import('../game.js').TournamentState} tournament
 * @returns {TournamentRecordInfo}
 */
function createTournamentRecordInfo(tournament) {
  const common = {
    tournamentId: tournament.competitionId,
    name: tournament.name,
    startTime: tournament.startTime,
    initialStack: tournament.initialStack,
    level: tournament.level,
    buyIn: tournament.buyIn,
    durationMinutes: tournament.durationMinutes,
    levelDurationTicks: tournament.levelDurationTicks,
    speed: tournament.speed,
  };

  return tournament.kind === "mtt"
    ? { ...common, kind: tournament.kind, speed: tournament.speed }
    : { ...common, kind: tournament.kind };
}

/**
 * Starts recording a new hand
 * @param {Game} game
 */
export function startHand(game) {
  const recorder = getRecorder(game.id);
  recorder.actions = [];
  recorder.actionCounter = 0;
  recorder.currentStreet = "Preflop";
  recorder.startTime = new Date().toISOString();
  recorder.tableName = game.tableName ?? game.id;
  recorder.tableHandle = game.id;
  recorder.dealerSeat = game.button;
  recorder.blinds = { ...game.blinds };
  recorder.boardByStreet = new Map();

  // Capture tournament info if this is a tournament
  if (game.tournament) {
    // Set tournament start time on first hand
    game.tournament.startTime ??= /** @type {string} */ (recorder.startTime);
    recorder.tournament = createTournamentRecordInfo(game.tournament);
  } else {
    delete recorder.tournament;
  }

  recorder.players = recordPlayersAtTable(game);
}

/**
 * Everyone at the table when the hand is dealt, as the OHH spec asks,
 * marking those sitting out of it, even without chips.
 * @param {Game} game
 * @returns {Recorder["players"]}
 */
function recordPlayersAtTable(game) {
  /** @type {Recorder["players"]} */
  const players = [];
  for (const [i, seat] of game.seats.entries()) {
    if (seat.empty) continue;
    players.push({
      id: seat.player.id,
      seat: seatIndex(i),
      name: seat.player.name ?? null,
      starting_stack: seat.stack + seat.bet, // Include any posted blinds
      is_sitting_out: !Seat.isDealtIn(seat),
    });
  }
  return players;
}

/**
 * @param {OHHHand} hand
 * @param {Id} playerId
 */
export function wasDealtIn(hand, playerId) {
  return hand.players.some(
    (player) => player.id === playerId && !player.is_sitting_out,
  );
}

/**
 * Records a post blind action
 * @param {string} gameId
 * @param {string} playerId
 * @param {'sb' | 'bb' | 'ante'} blindType
 * @param {Cents} amount
 */
export function recordBlind(gameId, playerId, blindType, amount) {
  const recorder = getRecorder(gameId);
  const actionMap = {
    sb: "Post SB",
    bb: "Post BB",
    ante: "Post Ante",
  };
  recorder.actions.push({
    action_number: ++recorder.actionCounter,
    player_id: playerId,
    action: actionMap[blindType],
    amount,
  });
}

/**
 * @param {string} gameId
 * @param {string} playerId
 * @param {Card[]} cards
 */
export function recordDealtCards(gameId, playerId, cards) {
  const recorder = getRecorder(gameId);
  recorder.actions.push({
    action_number: ++recorder.actionCounter,
    player_id: playerId,
    action: "Dealt Cards",
    cards,
  });
}

/**
 * Records a betting action
 * @param {string} gameId
 * @param {string} playerId
 * @param {string} action - fold, check, call, bet, raise
 * @param {Cents} [amount]
 * @param {boolean} [isAllIn]
 */
export function recordAction(
  gameId,
  playerId,
  action,
  amount,
  isAllIn = false,
) {
  const recorder = getRecorder(gameId);

  // Capitalize action for OHH format
  const ohhAction = action.charAt(0).toUpperCase() + action.slice(1);

  /** @type {OHHAction} */
  const actionObj = {
    action_number: ++recorder.actionCounter,
    player_id: playerId,
    action: ohhAction,
    street: recorder.currentStreet,
  };

  if (amount !== undefined) {
    actionObj.amount = amount;
    actionObj.is_allin = isAllIn;
  }

  recorder.actions.push(actionObj);
}

/** @type {Record<"flop" | "turn" | "river" | "showdown", Street>} */
const OHH_STREETS = {
  flop: "Flop",
  turn: "Turn",
  river: "River",
  showdown: "Showdown",
};

/**
 * @param {string} gameId
 * @param {keyof typeof OHH_STREETS} street
 * @param {Card[]} [boardCards]
 */
export function recordStreet(gameId, street, boardCards) {
  const recorder = getRecorder(gameId);
  recorder.currentStreet = OHH_STREETS[street];

  if (boardCards && boardCards.length > 0) {
    // Store a copy to avoid mutation when more cards are dealt
    recorder.boardByStreet.set(recorder.currentStreet, [...boardCards]);
  }
}

/**
 * @param {string} gameId
 * @param {string} playerId
 * @param {Card[]} cards
 * @param {boolean} shows - true if showing, false if mucking
 */
export function recordShowdown(gameId, playerId, cards, shows) {
  const recorder = getRecorder(gameId);
  /** @type {OHHAction} */
  const action = {
    action_number: ++recorder.actionCounter,
    player_id: playerId,
    action: shows ? "Shows Cards" : "Mucks Cards",
    street: recorder.currentStreet,
  };
  if (shows) {
    action.cards = cards;
  }
  recorder.actions.push(action);
}

/**
 * Builds OHH rounds array from recorded actions
 * @param {Recorder} recorder
 * @returns {OHHRound[]}
 */
function buildRounds(recorder) {
  /** @type {OHHRound[]} */
  const rounds = [];
  /** @type {OHHRound|undefined} */
  let currentRound;
  let roundId = 0;
  /** @type {Set<Street>} */
  const streetsWithRounds = new Set();

  for (const action of recorder.actions) {
    // Use the street stored with each action
    const actionStreet = action.street ?? "Preflop";

    // Create new round if needed
    if (!currentRound || currentRound.street !== actionStreet) {
      currentRound = {
        id: roundId++,
        street: actionStreet,
        actions: [],
      };

      // Add board cards if this street has them
      const streetCards = recorder.boardByStreet.get(actionStreet);
      if (streetCards) {
        currentRound.cards = streetCards;
      }

      rounds.push(currentRound);
      streetsWithRounds.add(actionStreet);
    }

    const actionCopy = { ...action };
    delete actionCopy.street;
    if (actionCopy.amount !== undefined) {
      actionCopy.amount = toDollars(actionCopy.amount);
    }
    currentRound.actions.push(actionCopy);
  }

  // Add rounds for streets that have board cards but no actions (all-in scenario)
  // This ensures the river is recorded even when no one can act
  /** @type {Street[]} */
  const streetOrder = ["Flop", "Turn", "River"];
  for (const street of streetOrder) {
    if (!streetsWithRounds.has(street) && recorder.boardByStreet.has(street)) {
      rounds.push({
        id: roundId++,
        street,
        cards: recorder.boardByStreet.get(street),
        actions: [],
      });
    }
  }

  return rounds;
}

/**
 * @param {TournamentRecordInfo} [tournament]
 * @returns {OHHTournamentInfo|undefined}
 */
function buildTournamentInfo(tournament) {
  if (!tournament) return;

  return {
    tournament_number: tournament.tournamentId,
    name: tournament.name,
    start_date_utc: /** @type {string} */ (tournament.startTime),
    currency: "USD",
    buyin_amount: toDollars(tournament.buyIn),
    fee_amount: 0,
    initial_stack: toDollars(tournament.initialStack),
    type: tournament.kind === "mtt" ? "MTT" : "STT",
    flags: tournament.kind === "mtt" ? [] : ["SNG"],
    speed: {
      type: Tournament.getTournamentSpeedPreset(tournament.speed).label,
      round_time: ticksToSeconds(tournament.levelDurationTicks),
    },
  };
}

/**
 * Finalizes and saves the current hand
 * @param {Game} game
 * @param {PotResult[]} [potResults]
 * @param {number} [handNumber]
 * @returns {OHHHand}
 */
export function captureHand(
  game,
  potResults = [],
  handNumber = game.handNumber,
) {
  const recorder = getRecorder(game.id);

  const pots = potResults.map((pot, index) => ({
    number: index,
    amount: toDollars(pot.potAmount),
    winning_hand: pot.winningHand
      ? HandRankings.formatHand(pot.winningHand)
      : null,
    ...(pot.winningCards ? { winning_cards: pot.winningCards } : {}),
    player_wins: pot.awards.map((award) => {
      const seat = Seat.occupiedAt(game.seats, award.seat);
      return {
        player_id: seat.player.id,
        win_amount: toDollars(award.amount),
        contributed_rake: 0,
      };
    }),
  }));

  const playersInDollars = recorder.players.map((p) => ({
    ...p,
    starting_stack: toDollars(p.starting_stack),
  }));

  /** @type {OHHHand} */
  const hand = {
    spec_version: "1.4.7",
    site_name: "Pluton Poker",
    game_number: `${game.id}-${handNumber}`,
    start_date_utc: recorder.startTime ?? new Date().toISOString(),
    game_type: "Holdem",
    bet_limit: { bet_type: "NL" },
    table_name: recorder.tableName,
    table_handle: recorder.tableHandle,
    table_size: game.seats.length,
    dealer_seat: recorder.dealerSeat,
    small_blind_amount: toDollars(recorder.blinds.small),
    big_blind_amount: toDollars(recorder.blinds.big),
    ante_amount: toDollars(recorder.blinds.ante),
    players: playersInDollars,
    rounds: buildRounds(recorder),
    pots,
  };

  const tournamentInfo = buildTournamentInfo(recorder.tournament);
  if (tournamentInfo) {
    hand.tournament = true;
    hand.tournament_info = tournamentInfo;
  }

  // Reset recorder immediately so a quickly starting next hand cannot be wiped
  // by this hand's asynchronous file write completion.
  recorder.actions = [];
  recorder.actionCounter = 0;
  recorder.currentStreet = "Preflop";
  delete recorder.startTime;
  recorder.tableName = game.tableName ?? game.id;
  recorder.tableHandle = game.id;
  recorder.players = [];
  recorder.boardByStreet = new Map();
  // Note: tournament info is kept but will be refreshed on next startHand

  return hand;
}

/**
 * @param {string} gameId
 * @param {OHHHand} hand
 * @returns {OHHHand}
 */
export function persistHand(gameId, hand) {
  writeHandToFile(gameId, hand);
  return hand;
}

/**
 * Finalizes and saves the current hand
 * @param {Game} game
 * @param {PotResult[]} [potResults]
 * @param {number} [handNumber]
 * @returns {Promise<OHHHand>}
 */
export async function finalizeHand(
  game,
  potResults = [],
  handNumber = game.handNumber,
) {
  const hand = captureHand(game, potResults, handNumber);
  writeHandToFile(game.id, hand);
  return hand;
}

/**
 * Clears the recorder for a game (for testing)
 * @param {string} gameId
 */
export function clearRecorder(gameId) {
  recorders.delete(gameId);
}
