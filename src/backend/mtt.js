import * as PokerGame from "./poker/game.js";
import { TIMER_INTERVAL } from "./poker/game-constants.js";
import { startBreak, tickClock } from "./poker/tournament-clock.js";
import { normalizeTournamentName } from "./mtt-metadata.js";
import {
  applyTournamentStateToTable,
  isHandSettled,
  isTableReadyForNextHand,
  syncWaitingTableState,
  getOpenTables,
  getPopulatedOpenTables,
  clearTableWinner,
  resetClosedTable,
  canStartPendingBreak,
  canCoordinateTournament,
} from "./mtt-table-state.js";
import { finishTournament } from "./mtt-finish.js";
import { recoverFinishedMttFromSummary } from "./mtt-recovery.js";
import { buildTournamentView } from "./mtt-view.js";
import {
  getActiveSeatIndexes,
  getEntrantSeat,
  getEntrantSeatContext,
  getSeatedContenders,
  getWaitingEntrants,
  movePlayer,
} from "./mtt-seating.js";
import { rebalanceTournament } from "./mtt-reconciliation.js";
import {
  allocateManagedTableIdentity,
  renameManagedFinalTable,
} from "./mtt-table-names.js";
import { addTournamentEntrant, showEntrantAs } from "./mtt-registration.js";
import { createStartingTables } from "./mtt-start.js";
import { recalculateMttSchedule } from "./mtt-schedule.js";
import { createManagedTournament } from "./mtt-creation.js";
import {
  applyEntryPeriodCutoff,
  isEntryPeriodOpen,
} from "./mtt-entry-policy.js";
import {
  finalizeRebuyDecision,
  handleRebuyDecisionAction,
  processTableAfterHand,
} from "./mtt-rebuys.js";
import {
  applyRebuyPeriodTransition,
  callRebuyClock,
  tickRebuyDecisionClocks,
} from "./mtt-rebuy-clock.js";
import { createInactiveTournamentEvictor } from "./mtt-eviction.js";
import {
  deleteSavedTournament,
  loadSavedTournament,
  saveTournament,
} from "./saved-tournament.js";

/**
 * @typedef {import('./user.js').User} User
 * @typedef {import('./poker/types.js').Cents} Cents
 * @typedef {import('../shared/duration.js').Ticks} Ticks
 * @typedef {import('../shared/duration.js').Seconds} Seconds
 * @typedef {import('../shared/duration.js').Minutes} Minutes
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {"registration"|"running"|"finished"} TournamentStatus
 * @typedef {"registered"|"seated"|"eliminated"|"winner"} EntrantStatus
 *
 * @typedef {{ tableId: string, seatIndex: import('./poker/seat-index.js').SeatIndex }} EntrantSeat
 *
 * A tournament recovered from its summary knows the table its winner
 * finished at, but not their seat.
 * @typedef {{ status: "registered" }
 *   | ({ status: "seated" } & EntrantSeat)
 *   | { status: "eliminated", finishPosition: number }
 *   | { status: "winner", finishPosition: 1, tableId: string, seatIndex?: import('./poker/seat-index.js').SeatIndex }} EntrantState
 *
 * @typedef {object} TournamentEntrant
 * @property {string} playerId
 * @property {string} [name]
 * @property {string} [avatarRevision]
 * @property {EntrantState} state
 * @property {Cents} stack
 * @property {number} handsPlayed
 * @property {number} rebuysUsed
 * @property {number} registrationOrder
 *
 * @typedef {object} ManagedTable
 * @property {string} tableId
 * @property {string} tableName
 * @property {number} createdOrder
 * @property {string} createdAt
 * @property {string} [closedAt]
 * @property {number} [handNumber]
 *
 * @typedef {object} ManagedTournament
 * @property {string} id
 * @property {string} name
 * @property {TournamentStatus} status
 * @property {string} ownerId
 * @property {string} [ownerName]
 * @property {number} buyIn
 * @property {number} tableSize
 * @property {number} initialStack
 * @property {import('../shared/tournament.js').MttSpeed} speed
 * @property {number} maxRebuys
 * @property {number} entryPeriodLevels
 * @property {boolean} entryPeriodOpen
 * @property {number} level
 * @property {Ticks} levelTicks
 * @property {import('./poker/tournament-clock.js').BreakPhase} breakPhase
 * @property {boolean} pendingRebalance
 * @property {import('../shared/tournament.js').BlindLevel[]} blindLevels
 * @property {Ticks} levelDurationTicks
 * @property {number[]} breakAfterLevels
 * @property {Ticks} breakDurationTicks
 * @property {Minutes} durationMinutes
 * @property {string} createdAt
 * @property {string} [startedAt]
 * @property {string} [endedAt]
 * @property {Map<string, TournamentEntrant>} entrants
 * @property {ManagedTable[]} tables
 * @property {number} nextRegistrationOrder
 * @property {NodeJS.Timeout} [tickTimer]
 */

/**
 * @typedef {object} ManagedTournamentViewTable
 * @property {string} tableId
 * @property {string} tableName
 * @property {number} playerCount
 * @property {number} handNumber
 * @property {boolean} waiting
 * @property {boolean} closed
 *
 * @typedef {object} ManagedTournamentViewEntrant
 * @property {string} playerId
 * @property {string} [name]
 * @property {string} [avatarRevision]
 * @property {EntrantStatus} status
 * @property {Cents} stack
 * @property {string} [tableId]
 * @property {number} [seatIndex]
 * @property {number} [finishPosition]
 *
 * @typedef {ManagedTournamentViewEntrant & { netWinnings: Cents }} ManagedTournamentStanding
 *
 * @typedef {(
 *   | { status: "registration", standings: [] }
 *   | { status: "running", standings: ManagedTournamentStanding[], startedAt: string }
 *   | { status: "finished", standings: ManagedTournamentStanding[], startedAt: string, endedAt: string }
 * )} ManagedTournamentStatusView
 *
 * @typedef {ManagedTournamentViewDetails & ManagedTournamentStatusView} ManagedTournamentView
 *
 * @typedef {object} ManagedTournamentViewDetails
 * @property {string} id
 * @property {string} name
 * @property {string} ownerId
 * @property {{ id: string, name?: string }} owner
 * @property {Cents} buyIn
 * @property {Cents} prizePool
 * @property {number} maxRebuys
 * @property {number} entryPeriodLevels
 * @property {boolean} entryPeriodOpen
 * @property {number} tableSize
 * @property {import('../shared/tournament.js').MttSpeed} speed
 * @property {number} level
 * @property {Seconds} timeToNextLevel
 * @property {boolean} onBreak
 * @property {boolean} pendingBreak
 * @property {import('../shared/tournament.js').BlindLevel[]} blindLevels
 * @property {Ticks} levelDurationTicks
 * @property {number[]} breakAfterLevels
 * @property {Ticks} breakDurationTicks
 * @property {Minutes} durationMinutes
 * @property {string} createdAt
 * @property {ManagedTournamentViewEntrant[]} entrants
 * @property {ManagedTournamentViewTable[]} tables
 * @property {{ isOwner: boolean, status: EntrantStatus|"not_registered", tableId?: string, seatIndex?: number, finishPosition?: number }} currentPlayer
 * @property {{ canRegister: boolean, canUnregister: boolean, canStart: boolean, canRename: boolean }} actions
 */

/**
 * @param {{
 *   games: Map<string, Game>,
 *   broadcastTableState?: (tableId: string) => void,
 *   broadcastTournamentState?: (tournamentId: string, playerMoves?: import('./mtt-seating.js').PlayerMovedEvent[]) => void,
 *   ensureTableTick?: (game: Game) => void,
 *   now?: () => string,
 *   setIntervalFn?: typeof setInterval,
 *   clearIntervalFn?: typeof clearInterval,
 * }} params
 */
export function createMttManager({
  games,
  broadcastTableState = () => {},
  broadcastTournamentState = () => {},
  ensureTableTick = () => {},
  now = () => new Date().toISOString(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
}) {
  /** @type {Map<string, ManagedTournament>} */
  const tournaments = new Map();
  const evictInactiveTournaments = createInactiveTournamentEvictor();

  /**
   * The tournament, from memory or else from its save, and kept in memory.
   * @param {string} tournamentId
   * @returns {ManagedTournament | undefined}
   */
  function findTournament(tournamentId) {
    const tournament =
      tournaments.get(tournamentId) ?? loadSavedTournament(tournamentId);
    if (tournament) tournaments.set(tournamentId, tournament);
    return tournament;
  }

  /**
   * @param {string} tournamentId
   * @returns {ManagedTournament}
   */
  function requireTournament(tournamentId) {
    const tournament = findTournament(tournamentId);
    if (!tournament) {
      throw new Error("tournament not found");
    }
    return tournament;
  }

  /**
   * @param {string} tournamentId
   * @returns {ManagedTournament | undefined}
   */
  function findTournamentViewState(tournamentId) {
    const tournament = findTournament(tournamentId);
    if (tournament) return tournament;

    const recoveredTournament = recoverFinishedMttFromSummary(tournamentId);
    if (recoveredTournament) {
      tournaments.set(tournamentId, recoveredTournament);
    }
    return recoveredTournament;
  }

  /**
   * @param {string} tournamentId
   * @returns {ManagedTournament}
   */
  function requireTournamentViewState(tournamentId) {
    const tournament = findTournamentViewState(tournamentId);
    if (!tournament) throw new Error("tournament not found");
    return tournament;
  }

  /**
   * @param {TournamentEntrant} entrant
   */
  function syncEntrantToTable(entrant) {
    const entrantSeat = getEntrantSeat(entrant.state);
    if (!entrantSeat) return;

    const { game, seat } = getEntrantSeatContext(games, entrantSeat);

    seat.player.name = entrant.name;
    if (entrant.avatarRevision) {
      seat.player.avatarRevision = entrant.avatarRevision;
    } else {
      delete seat.player.avatarRevision;
    }
    broadcastTableState(game.id);
  }

  /**
   * @param {ManagedTournament} tournament
   * @param {Iterable<string>} tableIds
   * @param {import('./mtt-seating.js').PlayerMovedEvent[]} [playerMoves]
   */
  function broadcastTables(tournament, tableIds, playerMoves = []) {
    for (const tableId of tableIds) {
      broadcastTableState(tableId);
    }
    broadcastTournamentState(tournament.id, playerMoves);
  }

  /**
   * @param {ManagedTournament} tournament
   */
  function stopTicking(tournament) {
    if (tournament.tickTimer) {
      clearIntervalFn(tournament.tickTimer);
      delete tournament.tickTimer;
    }
  }

  /**
   * @param {ManagedTournament} tournament
   */
  function startTicking(tournament) {
    stopTicking(tournament);
    const tickTimer = setIntervalFn(() => {
      tickTournament(tournament.id);
    }, TIMER_INTERVAL);
    tickTimer.unref();
    tournament.tickTimer = tickTimer;
  }

  /**
   * @param {ManagedTournament} tournament
   * @param {{ finalTable: boolean }} options
   * @returns {{ table: ManagedTable, game: Game }}
   */
  function createManagedTable(tournament, options) {
    const { tableName, createdOrder } = allocateManagedTableIdentity(
      tournament,
      options,
    );
    const game = PokerGame.createMttTable({
      seats: tournament.tableSize,
      buyIn: tournament.buyIn,
      tournamentId: tournament.id,
      tournamentName: tournament.name,
      tableName,
      startTime: tournament.startedAt,
      level: tournament.level,
      speed: tournament.speed,
      schedule: tournament,
    });

    applyTournamentStateToTable(tournament, game);
    const table = {
      tableId: game.id,
      tableName,
      createdOrder,
      // Tables are only created once the tournament has started.
      createdAt: /** @type {string} */ (tournament.startedAt),
    };
    tournament.tables.push(table);
    games.set(game.id, game);
    return { table, game };
  }

  /**
   * @param {ManagedTournament} tournament
   * @param {Array<{ table: ManagedTable, game: Game, activePlayers: number }>} populatedTables
   * @param {Array<{ table: ManagedTable, game: Game, activePlayers: number }>} openTables
   * @param {Set<string>} changedTables
   * @param {import('./mtt-seating.js').PlayerMovedEvent[]} playerMoves
   */
  function mergeIntoFinalTable(
    tournament,
    populatedTables,
    openTables,
    changedTables,
    playerMoves,
  ) {
    const { game: finalGame } = createManagedTable(tournament, {
      finalTable: true,
    });
    changedTables.add(finalGame.id);

    const tablesInMoveOrder = [...populatedTables].sort(
      (a, b) => a.table.createdOrder - b.table.createdOrder,
    );

    for (const entry of tablesInMoveOrder) {
      const activeSeatIndexes = getActiveSeatIndexes(entry.game).sort(
        (a, b) => a - b,
      );
      for (const seatIndex of activeSeatIndexes) {
        playerMoves.push(
          movePlayer(tournament, entry.game, seatIndex, finalGame),
        );
      }
    }

    for (const entry of openTables) {
      changedTables.add(entry.game.id);
      entry.table.closedAt = now();
      clearTableWinner(entry.game);
      resetClosedTable(entry.game);
      applyTournamentStateToTable(tournament, entry.game);
    }
  }

  /**
   * @param {ManagedTournament} tournament
   * @param {Iterable<string>} tableIds
   */
  function syncTables(tournament, tableIds) {
    for (const tableId of tableIds) {
      const game = /** @type {Game} */ (games.get(tableId));
      clearTableWinner(game);
      syncWaitingTableState(tournament, game, ensureTableTick);
    }
  }

  /**
   * @param {ManagedTournament} tournament
   * @param {Set<string>} changedTableIds
   */
  function maybeStartPendingBreak(tournament, changedTableIds) {
    if (!canStartPendingBreak(tournament, games)) return;

    startBreak(tournament);
    for (const table of tournament.tables) {
      changedTableIds.add(table.tableId);
    }
  }

  /**
   * @param {ManagedTournament} tournament
   * @param {Set<string>} changedTableIds
   * @returns {boolean}
   */
  function maybeFinishTournament(tournament, changedTableIds) {
    const tablesSettled = getOpenTables(tournament, games).every((entry) =>
      isTableReadyForNextHand(entry.game),
    );
    const contenders = getSeatedContenders(tournament, games);
    if (
      !tablesSettled ||
      contenders.length !== 1 ||
      getWaitingEntrants(tournament).length !== 0
    ) {
      return false;
    }

    finishTournament(
      tournament,
      games,
      ensureTableTick,
      now,
      /** @type {import('./mtt-seating.js').SeatedEntrant} */ (contenders[0]),
    );
    stopTicking(tournament);
    for (const table of tournament.tables) {
      changedTableIds.add(table.tableId);
    }
    return true;
  }

  /**
   * @param {ManagedTournament} tournament
   * @param {Set<string>} changedTableIds
   * @param {import('./mtt-seating.js').PlayerMovedEvent[]} playerMoves
   * @param {boolean} detectWinner
   * @returns {boolean}
   */
  function coordinateTournament(
    tournament,
    changedTableIds,
    playerMoves,
    detectWinner,
  ) {
    if (detectWinner && maybeFinishTournament(tournament, changedTableIds)) {
      return true;
    }

    const balancedTables = rebalanceTournament(
      tournament,
      games,
      now,
      {
        createRegularTable: () =>
          createManagedTable(tournament, { finalTable: false }),
        renameFinalTable: ({ table, game }) => {
          renameManagedFinalTable(tournament, table, game);
        },
        mergeIntoFinalTable: (populatedTables, openTables, changedTables) => {
          mergeIntoFinalTable(
            tournament,
            populatedTables,
            openTables,
            changedTables,
            playerMoves,
          );
        },
      },
      playerMoves,
    );
    for (const tableId of balancedTables) changedTableIds.add(tableId);
    return false;
  }

  /**
   * @param {ManagedTournament} tournament
   * @param {Set<string>} changedTableIds
   */
  function holdTablesForWaitingEntrants(tournament, changedTableIds) {
    if (getWaitingEntrants(tournament).length === 0) return;

    tournament.pendingRebalance = true;
    for (const entry of getOpenTables(tournament, games)) {
      if (entry.game.hand.phase === "waiting") {
        changedTableIds.add(entry.game.id);
      }
    }
  }

  /**
   * @param {ManagedTournament} tournament
   * @param {Set<string>} changedTableIds
   * @param {{ broadcastAllOpenTables?: boolean, detectWinner?: boolean }} [options]
   */
  function reconcileTournament(
    tournament,
    changedTableIds,
    { broadcastAllOpenTables = false, detectWinner = true } = {},
  ) {
    /** @type {import('./mtt-seating.js').PlayerMovedEvent[]} */
    const playerMoves = [];

    if (canCoordinateTournament(tournament, games)) {
      if (
        coordinateTournament(
          tournament,
          changedTableIds,
          playerMoves,
          detectWinner,
        )
      ) {
        broadcastTables(tournament, changedTableIds);
        return;
      }
    } else {
      holdTablesForWaitingEntrants(tournament, changedTableIds);
    }

    const tableIds = broadcastAllOpenTables
      ? getOpenTables(tournament, games).map((entry) => entry.table.tableId)
      : changedTableIds;
    syncTables(tournament, tableIds);
    broadcastTables(tournament, tableIds, playerMoves);
  }

  /**
   * @param {string} tournamentId
   */
  function tickTournament(tournamentId) {
    // Its timer runs from the start until the tournament finishes or closes.
    const tournament = /** @type {ManagedTournament} */ (
      tournaments.get(tournamentId)
    );

    /** @type {Set<string>} */
    const changedTableIds = new Set();
    const finalizedRebuyDecision = tickRebuyDecisionClocks(
      tournament,
      games,
      changedTableIds,
    );

    const entryPeriodWasOpen = isEntryPeriodOpen(tournament);
    const canStartBreak = getPopulatedOpenTables(tournament, games).every(
      (entry) => isHandSettled(entry.game),
    );
    const { completedLevel } = tickClock(tournament, canStartBreak);
    applyEntryPeriodCutoff(tournament, completedLevel);
    applyRebuyPeriodTransition(
      tournament,
      games,
      entryPeriodWasOpen,
      changedTableIds,
    );
    reconcileTournament(tournament, changedTableIds, {
      broadcastAllOpenTables: true,
      detectWinner: finalizedRebuyDecision,
    });
  }

  /**
   * @param {string} tournamentId
   * @param {User} user
   * @returns {ManagedTournamentView}
   */
  function registerPlayer(tournamentId, user) {
    const tournament = requireTournament(tournamentId);
    addTournamentEntrant(tournament, user);
    recalculateMttSchedule(tournament);

    if (tournament.status === "running") {
      reconcileTournament(tournament, new Set(), {
        broadcastAllOpenTables: true,
      });
    } else {
      saveTournament(tournament);
      broadcastTournamentState(tournament.id);
    }
    return buildTournamentView(tournament, games, user.id);
  }

  return {
    /**
     * @param {{ owner: User, buyIn: number, tableSize: number, speed?: unknown, maxRebuys?: unknown, entryPeriodLevels?: unknown }} options
     */
    createTournament({
      owner,
      buyIn,
      tableSize,
      speed,
      maxRebuys,
      entryPeriodLevels,
    }) {
      const tournament = createManagedTournament({
        owner,
        buyIn,
        tableSize,
        createdAt: now(),
        speed,
        maxRebuys,
        entryPeriodLevels,
      });

      tournaments.set(tournament.id, tournament);
      registerPlayer(tournament.id, owner);
      return tournament.id;
    },

    /**
     * @param {string} tournamentId
     * @returns {ManagedTournament|undefined}
     */
    getTournament: findTournament,

    registerPlayer,

    /**
     * @param {string} tournamentId
     * @param {unknown} name
     * @param {string} actorId
     * @returns {ManagedTournamentView}
     */
    renameTournament(tournamentId, name, actorId) {
      const tournament = requireTournament(tournamentId);
      if (tournament.ownerId !== actorId) {
        throw new Error("only the tournament owner can rename");
      }
      if (tournament.status === "finished") {
        throw new Error("a finished tournament keeps its name");
      }

      tournament.name = normalizeTournamentName(name);
      if (tournament.status === "registration") saveTournament(tournament);
      for (const table of tournament.tables) {
        const game = /** @type {Game} */ (games.get(table.tableId));
        /** @type {NonNullable<Game["tournament"]>} */ (game.tournament).name =
          tournament.name;
      }
      broadcastTournamentState(tournament.id);
      return buildTournamentView(tournament, games, actorId);
    },

    /**
     * @param {string} tournamentId
     * @param {string} playerId
     * @param {string} actorId
     * @returns {ManagedTournamentView}
     */
    unregisterPlayer(tournamentId, playerId, actorId) {
      const tournament = requireTournament(tournamentId);
      if (tournament.status !== "registration") {
        throw new Error("registration is closed");
      }
      if (playerId !== actorId) {
        throw new Error("cannot unregister another player");
      }
      const entrant = tournament.entrants.get(playerId);
      if (!entrant || entrant.state.status !== "registered") {
        throw new Error("player is not registered");
      }

      tournament.entrants.delete(playerId);
      recalculateMttSchedule(tournament);
      saveTournament(tournament);
      broadcastTournamentState(tournament.id);
      return buildTournamentView(tournament, games, actorId);
    },

    /**
     * @param {string} tournamentId
     * @param {string} actorId
     * @returns {ManagedTournamentView}
     */
    startTournament(tournamentId, actorId) {
      const tournament = requireTournament(tournamentId);
      if (tournament.ownerId !== actorId) {
        throw new Error("only the tournament owner can start");
      }
      if (tournament.status !== "registration") {
        throw new Error("tournament already started");
      }
      if (tournament.entrants.size < 2) {
        throw new Error("need at least 2 registered players");
      }

      tournament.status = "running";
      deleteSavedTournament(tournament.id);
      tournament.entryPeriodOpen = tournament.entryPeriodLevels > 0;
      tournament.startedAt = now();
      const createdTableIds = createStartingTables(
        tournament,
        (options) => createManagedTable(tournament, options),
        ensureTableTick,
      );
      startTicking(tournament);
      broadcastTables(tournament, createdTableIds);
      return buildTournamentView(tournament, games, actorId);
    },

    /**
     * @param {string} tournamentId
     * @param {string} playerId
     * @returns {ManagedTournamentView}
     */
    getTournamentView(tournamentId, playerId) {
      const tournament = requireTournamentViewState(tournamentId);
      return buildTournamentView(tournament, games, playerId);
    },

    /**
     * @param {string} tournamentId
     * @param {string} playerId
     * @returns {ManagedTournamentView | undefined}
     */
    findTournamentView(tournamentId, playerId) {
      const tournament = findTournamentViewState(tournamentId);
      return tournament && buildTournamentView(tournament, games, playerId);
    },

    /**
     * @param {User} user
     */
    syncUser(user) {
      for (const tournament of tournaments.values()) {
        const isOwner = tournament.ownerId === user.id;
        const entrant = tournament.entrants.get(user.id);
        if (!isOwner && !entrant) continue;

        if (isOwner) {
          tournament.ownerName = user.name;
        }
        if (entrant) {
          showEntrantAs(entrant, user);
          syncEntrantToTable(entrant);
        }
        broadcastTournamentState(tournament.id);
      }
    },

    /**
     * @param {import('./poker/seat.js').Player} player
     * @param {Game} game
     * @param {string} action
     * @returns {boolean}
     */
    handleTableAction(player, game, action) {
      if (game.kind !== "mtt") {
        return false;
      }

      // A tournament's tables live only as long as the tournament does.
      const tournament = /** @type {ManagedTournament} */ (
        tournaments.get(game.tournamentId)
      );
      if (action === "callClock" && callRebuyClock(game, player.id)) {
        reconcileTournament(tournament, new Set([game.id]), {
          detectWinner: false,
        });
        return true;
      }

      if (!handleRebuyDecisionAction(tournament, game, player.id, action)) {
        return false;
      }

      const changedTableIds = new Set([game.id]);
      finalizeRebuyDecision(tournament, game);
      reconcileTournament(tournament, changedTableIds);
      return true;
    },

    /**
     * @param {import('./poker/game.js').MttGame} game
     */
    handleHandFinalized(game) {
      const tournament = /** @type {ManagedTournament} */ (
        tournaments.get(game.tournamentId)
      );

      /** @type {Set<string>} */
      const changedTableIds = new Set([game.id]);
      const entryPeriodWasOpen = isEntryPeriodOpen(tournament);
      maybeStartPendingBreak(tournament, changedTableIds);
      applyRebuyPeriodTransition(
        tournament,
        games,
        entryPeriodWasOpen,
        changedTableIds,
      );
      processTableAfterHand(tournament, game);
      reconcileTournament(tournament, changedTableIds);
    },

    /**
     * @param {string} tournamentId
     */
    tickTournament,

    /**
     * @param {import('./mtt-eviction.js').ClientConnections} clientConnections
     * @param {number} [now]
     * @returns {string[]} the ids of the evicted tournaments
     */
    evictInactiveTournaments(clientConnections, now) {
      return evictInactiveTournaments({
        tournaments,
        games,
        clientConnections,
        now,
      });
    },

    close() {
      for (const tournament of tournaments.values()) {
        stopTicking(tournament);
      }
    },
  };
}
