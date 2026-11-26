import * as Id from "../id.js";
import * as ActionClock from "./action-clock.js";
import * as Deck from "./deck.js";
import * as Seat from "./seat.js";
import { FIRST_SEAT } from "./seat-index.js";
import { initialRandomState } from "./rng.js";
import * as Tournament from "../../shared/tournament.js";
import { calculateTournamentSchedule } from "../tournament-schedule.js";
import { calculateBlindStructure } from "../../shared/blind-calculator.js";
export {
  gameStateSnapshot,
  stopGameTick,
  ensureGameTick,
  startHand,
  startHandAfterCountdown,
} from "./game-engine.js";
export { RUNOUT_DELAY_TICKS } from "./game-constants.js";
export {
  sitOutDisconnectedPlayers,
  autoStartNextHand,
  clearTable,
} from "./game-hand-lifecycle.js";
export { processGameFlow } from "./game-flow.js";

/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./deck.js').Card} Card
 * @typedef {import('./seat.js').Seat} Seat
 * @typedef {import('./seat.js').Player} PlayerType
 * @typedef {{ type: "gameState", gameId: string } | { type: "history", gameId: string, event: "handRecorded", handNumber: number } | { type: "social", gameId: string, action: "chat", seat: number, message: string } | { type: "social", gameId: string, action: "emote", seat: number, emoji: string } | { type: "handEnded", gameId: string, handNumber: number, potResults: import('./showdown.js').PotResult[], historyHand?: import('./hand-history/index.js').OHHHand }} BroadcastMessage
 * @typedef {(message: BroadcastMessage) => { recipients: number, maxPayloadBytes: number }} BroadcastHandler
 */

/**
 * @typedef {'waiting'|'preflop'|'flop'|'turn'|'river'|'showdown'} Phase
 */
/**
 * @typedef {object} Blinds
 * @property {Cents} ante - Ante amount
 * @property {Cents} small - Small blind amount
 * @property {Cents} big - Big blind amount
 */
/**
 * @typedef {object} Board
 * @property {Card[]} cards - Community cards
 */

/**
 * @typedef {object} Turn
 * @property {number} seat
 * @property {boolean} open - False while the turn waits out the pause after the previous action
 */

/**
 * @typedef {object} Hand
 * @property {Phase} phase - Current phase of the hand
 * @property {Cents} collectedPot - Chips collected from betting rounds and antes
 * @property {Cents} currentBet - Highest bet in current round
 * @property {number} lastRaiser - Seat index of last raiser (-1 if none)
 * @property {Turn} [turn] - Whose turn it is, if anyone's
 * @property {Cents} lastRaiseSize - Size of the last raise (for min-raise calculation)
 */

/**
 * @typedef {object} WinnerMessage
 * @property {string} [playerName] - Winner's player name/ID (absent for split pots)
 * @property {string} [handRank] - Winning hand description (absent if won by fold)
 * @property {Cents} amount - Amount won
 * @property {boolean} isSplit - True when multiple players split the pot
 */

/**
 * @typedef {object} TournamentStateBase
 * @property {boolean} active - Whether this is a tournament game
 * @property {import('../id.js').Id} competitionId - Sit & Go id or parent MTT id
 * @property {string} name - Human-readable tournament name
 * @property {number} level - Current blind level (1-12)
 * @property {number} levelTicks - Ticks elapsed in current level
 * @property {boolean} onBreak - Currently in break period
 * @property {boolean} pendingBreak - Break will start after current hand ends
 * @property {number} breakTicks - Ticks elapsed in current break
 * @property {string|undefined} startTime - Tournament start time (ISO string)
 * @property {number} initialStack - Starting stack for each player
 * @property {number|undefined} winner - Seat index of tournament winner (undefined if ongoing)
 * @property {Cents} buyIn - Buy-in amount in cents
 * @property {import('../../shared/tournament.js').BlindLevel[]} blindLevels
 * @property {number} levelDurationTicks
 * @property {number[]} breakAfterLevels
 * @property {number} breakDurationTicks
 * @property {number} durationMinutes
 * @property {import('../../shared/tournament.js').TournamentSpeed} speed
 */

/**
 * @typedef {TournamentStateBase & { kind: "sitngo" }} SitAndGoTournamentState
 * @typedef {TournamentStateBase & { kind: "mtt", lastRebuyLevel: number|undefined }} MttTournamentState
 * @typedef {SitAndGoTournamentState|MttTournamentState} TournamentState
 */

/**
 * @typedef {object} RunoutState
 * @property {boolean} active - Whether runout is in progress
 * @property {number} delayTicks - Ticks remaining before dealing next street
 */

/**
 * @typedef {object} GameBase
 * @property {import('../id.js').Id} id - Game unique identifier
 * @property {boolean} running - Whether game is running
 * @property {import('./seat-index.js').SeatIndex} button
 * @property {Blinds} blinds - Blind structure
 * @property {string|undefined} tableName - Human-readable table name for history/UX
 * @property {Seat[]} seats - Array of seats
 * @property {Card[]} deck - Current deck
 * @property {number} [randomState] - The table's seeded generator, with RNG_SEED
 * @property {Board} board - Community cards
 * @property {Hand} hand - Current hand state
 * @property {number} handNumber - Current hand number (0 before first hand)
 * @property {number} [countdown] - Countdown ticks until hand starts
 * @property {boolean} [startingNextHand] - MTT coordinator may clear this to hold a requested hand start
 * @property {NodeJS.Timeout} [tickTimer] - Unified game tick timer (1 second interval)
 * @property {NodeJS.Timeout} [turnTimer] - Opens the pending turn once its pause has passed
 * @property {WinnerMessage} [winnerMessage] - Winner info to display after hand ends
 * @property {import('./action-clock.js').ActionClock} actionClock - Shared action timing state
 * @property {TournamentState} [tournament] - Tournament state
 * @property {RunoutState} [runout] - Runout state for all-in scenarios
 * @property {import('./showdown.js').PotResult[]} [pendingHandHistory] - Pot results to finalize after reveal window
 * @property {{ active: boolean, delayTicks: number }} [collectingBets] - Bet collection animation state
 * @property {import('../logger.js').Log} [handLog] - Deferred hand-level log record for the current hand
 * @property {import('../mtt-rebuys.js').RebuyDecision} [pendingRebuyDecision] - Concurrent post-hand MTT rebuy decisions
 */

/**
 * @typedef {GameBase & { kind: "cash" }} CashGame
 * @typedef {GameBase & { kind: "sitngo" }} SitAndGoGame
 * @typedef {SitAndGoGame & { tournament: SitAndGoTournamentState & { active: true } }} ActiveSitAndGoGame
 * @typedef {GameBase & { kind: "mtt", tournamentId: import('../id.js').Id }} MttGame
 * @typedef {GameBase & { kind: "bots" }} BotsGame - A learner's private table against engine bots
 * @typedef {CashGame|SitAndGoGame|MttGame|BotsGame} Game
 *
 * @typedef {object} BaseGameOptions
 * @property {number} [seats] - Number of seats
 * @property {Blinds} [blinds] - Blind structure
 * @property {string|undefined} [tableName] - Human-readable table name
 *
 * @typedef {BaseGameOptions & { kind?: "cash" }} CashGameOptions
 * @typedef {BaseGameOptions & { kind: "sitngo" }} SitAndGoGameOptions
 * @typedef {BaseGameOptions & { kind: "mtt", tournamentId: import('../id.js').Id }} MttGameOptions
 * @typedef {BaseGameOptions & { kind: "bots" }} BotsGameOptions
 * @typedef {CashGameOptions|SitAndGoGameOptions|MttGameOptions|BotsGameOptions} GameOptions
 */

/**
 * Creates initial hand state
 * @returns {Hand}
 */
export function createHand() {
  return {
    phase: "waiting",
    collectedPot: 0,
    currentBet: 0,
    lastRaiser: -1,
    lastRaiseSize: 0,
  };
}

/**
 * Creates a new game
 * @overload
 * @param {SitAndGoGameOptions} options
 * @returns {SitAndGoGame}
 */
/**
 * @overload
 * @param {MttGameOptions} options
 * @returns {MttGame}
 */
/**
 * @overload
 * @param {BotsGameOptions} options
 * @returns {BotsGame}
 */
/**
 * @overload
 * @param {CashGameOptions} [options]
 * @returns {CashGame}
 */
/**
 * @param {GameOptions} [options] - Game options
 * @returns {Game}
 */
export function create(options = {}) {
  const {
    seats: numberOfSeats = 9,
    blinds = { ante: 5, small: 25, big: 50 },
    tableName = undefined,
  } = options;
  const id = Id.generate();
  /** @type {Seat[]} */
  const seats = [];
  for (let i = 0; i < numberOfSeats; i += 1) {
    seats.push(Seat.empty());
  }
  const base = {
    id,
    running: true,
    button: FIRST_SEAT,
    blinds,
    tableName,
    seats,
    deck: Deck.create(),
    randomState: initialRandomState(),
    board: { cards: [] },
    hand: createHand(),
    handNumber: 0,
    actionClock: ActionClock.create(),
  };
  if (options.kind === "mtt") {
    return { ...base, kind: "mtt", tournamentId: options.tournamentId };
  }
  if (options.kind === "sitngo") return { ...base, kind: "sitngo" };
  if (options.kind === "bots") return { ...base, kind: "bots" };
  return { ...base, kind: "cash" };
}

/**
 * @typedef {object} TournamentOptions
 * @property {number} [seats] - Number of seats (default: 6)
 * @property {Cents} [buyIn] - Buy-in amount in cents
 * @property {import('../../shared/tournament.js').TournamentSpeed} [speed]
 * @property {number} [durationMinutes] - Legacy recovery duration
 */

/**
 * Creates a new tournament game
 * @param {TournamentOptions} [options] - Tournament options
 * @returns {ActiveSitAndGoGame}
 */
export function createTournament({
  seats: numberOfSeats = Tournament.DEFAULT_SEATS,
  buyIn = Tournament.DEFAULT_BUYIN.amount,
  speed = Tournament.DEFAULT_TOURNAMENT_SPEED,
  durationMinutes,
} = {}) {
  const schedule =
    durationMinutes !== undefined
      ? createLegacySitAndGoSchedule(numberOfSeats, durationMinutes)
      : calculateTournamentSchedule({
          playerCount: numberOfSeats,
          initialStack: Tournament.INITIAL_STACK,
          speed,
        });
  const level1Blinds =
    /** @type {import('../../shared/tournament.js').BlindLevel} */ (
      schedule.blindLevels[0]
    );
  const blinds = {
    ante: level1Blinds.ante,
    small: level1Blinds.small,
    big: level1Blinds.big,
  };

  const game = create({
    seats: numberOfSeats,
    blinds,
    kind: "sitngo",
    tableName: "Sit & Go Table",
  });

  /** @type {SitAndGoTournamentState & { active: true }} */
  const tournament = {
    active: true,
    kind: "sitngo",
    competitionId: game.id,
    name: "Sit & Go",
    level: 1,
    levelTicks: 0,
    onBreak: false,
    pendingBreak: false,
    breakTicks: 0,
    startTime: undefined,
    initialStack: Tournament.INITIAL_STACK,
    winner: undefined,
    buyIn,
    speed,
    ...schedule,
  };

  return { ...game, tournament };
}

function createLegacySitAndGoSchedule(numberOfSeats, durationMinutes) {
  const levelDurationMinutes = Tournament.SITNGO_LEVEL_DURATION_TICKS / 60;
  const structure = calculateBlindStructure({
    playerCount: numberOfSeats,
    startingStack: Tournament.INITIAL_STACK,
    tournamentDurationMinutes: durationMinutes,
    levelDurationMinutes,
    smallestChip: Tournament.getBlindsForLevel(1).small,
  });
  const blindLevels = structure.levels.map(({ level, ante, small, big }) => ({
    level,
    ante,
    small,
    big,
  }));
  return {
    blindLevels,
    levelDurationTicks: Tournament.SITNGO_LEVEL_DURATION_TICKS,
    breakAfterLevels: Tournament.getBreaksForLevelCount(blindLevels.length),
    breakDurationTicks: Tournament.BREAK_DURATION_TICKS,
    durationMinutes,
  };
}

/**
 * Creates a new multi-table tournament table
 * @param {{ seats?: number, buyIn?: Cents, tournamentId: import('../id.js').Id, tournamentName?: string, tableName: string, startTime: string|undefined, level?: number, speed?: import('../../shared/tournament.js').MttSpeed, schedule?: import('../../shared/tournament.js').TournamentSchedule }} options
 * @returns {Game}
 */
export function createMttTable({
  seats: numberOfSeats = Tournament.DEFAULT_SEATS,
  buyIn = Tournament.DEFAULT_BUYIN.amount,
  tournamentId,
  tournamentName = "Multi-Table Tournament",
  tableName,
  startTime,
  level = 1,
  speed = Tournament.DEFAULT_TOURNAMENT_SPEED,
  schedule,
}) {
  const tournamentSchedule = Tournament.copyTournamentSchedule(
    schedule ?? Tournament.createDefaultTournamentSchedule(speed),
  );
  const initialBlinds = tournamentSchedule.blindLevels.find(
    (blindLevel) => blindLevel.level === level,
  );
  if (!initialBlinds) {
    throw new Error(`Tournament blind schedule has no level ${level}`);
  }
  const blinds = {
    ante: initialBlinds.ante,
    small: initialBlinds.small,
    big: initialBlinds.big,
  };

  const game = create({
    seats: numberOfSeats,
    blinds,
    kind: "mtt",
    tournamentId,
    tableName,
  });

  game.tournament = {
    active: true,
    kind: "mtt",
    competitionId: tournamentId,
    name: tournamentName,
    level,
    levelTicks: 0,
    onBreak: false,
    pendingBreak: false,
    breakTicks: 0,
    startTime,
    initialStack: Tournament.INITIAL_STACK,
    winner: undefined,
    buyIn,
    speed,
    lastRebuyLevel: undefined,
    ...tournamentSchedule,
  };

  return game;
}

/**
 * @param {Game} game
 * @returns {boolean}
 */
export function hasTableTalk(game) {
  return game.kind !== "bots";
}

/**
 * @param {Game} game
 * @param {PlayerType} player
 * @returns {number} Seat index or -1 if not found
 */
export function findPlayerSeatIndex(game, player) {
  return game.seats.findIndex(
    (seat) => !seat.empty && seat.player.id === player.id,
  );
}
