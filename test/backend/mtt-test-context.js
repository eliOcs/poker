import * as Store from "../../src/backend/store.js";
import { createMttManager } from "../../src/backend/mtt.js";
import { spectatorView } from "./poker/test-helpers.js";

export const FINAL_TABLE_NAME = "Final Table";

/**
 * @param {string} id
 * @param {string} [name]
 * @returns {import("../../src/backend/user.js").User}
 */
export function createUser(id, name = id) {
  return {
    id,
    name,
    email: `${id}@example.com`,
    settings: { volume: 0.75, vibration: true },
  };
}

/**
 * @param {import("../../src/backend/poker/game.js").Game} game
 * @returns {number}
 */
export function countActivePlayers(game) {
  return spectatorView(game).seats.filter(
    (seat) => !seat.empty && seat.stack > 0,
  ).length;
}

const SPECTATOR_ID = "spectator";

/**
 * @param {ReturnType<typeof createMttManager>} manager
 * @param {string} tournamentId
 */
export function tournamentView(manager, tournamentId) {
  return manager.getTournamentView(tournamentId, SPECTATOR_ID);
}

/**
 * @param {ReturnType<typeof createMttManager>} manager
 * @param {string} tournamentId
 * @param {string} playerId
 */
export function entrantView(manager, tournamentId, playerId) {
  const entrant = tournamentView(manager, tournamentId).entrants.find(
    (candidate) => candidate.playerId === playerId,
  );
  if (!entrant) throw new Error(`No entrant ${playerId}`);
  return entrant;
}

/**
 * @param {ReturnType<typeof createMttManager>} manager
 * @param {string} tournamentId
 * @returns {number}
 */
export function acceptedRebuys(manager, tournamentId) {
  const { prizePool, buyIn, entrants } = tournamentView(manager, tournamentId);
  return prizePool / buyIn - entrants.length;
}

/** @typedef {{ manager: ReturnType<typeof createMttManager>, games: Map<string, import("../../src/backend/poker/game.js").Game> }} MttContext */

/**
 * @param {MttContext} ctx
 * @param {string} tournamentId
 */
export function openTables(ctx, tournamentId) {
  return tournamentView(ctx.manager, tournamentId).tables.filter(
    (table) => !table.closed,
  );
}

/**
 * @param {MttContext} ctx
 * @param {string} tournamentId
 * @returns {boolean[]}
 */
export function tablesClosed(ctx, tournamentId) {
  return tournamentView(ctx.manager, tournamentId).tables.map(
    (table) => table.closed,
  );
}

/**
 * @param {MttContext} ctx
 * @param {string} tournamentId
 * @returns {number}
 */
export function countTournamentActivePlayers(ctx, tournamentId) {
  return tournamentView(ctx.manager, tournamentId).tables.reduce(
    (count, table) => count + table.playerCount,
    0,
  );
}

/**
 * @param {MttContext} ctx
 * @param {string} tournamentId
 * @returns {import("../../src/backend/poker/game.js").Game|undefined}
 */
export function getOpenFinalTable(ctx, tournamentId) {
  const finalTable = openTables(ctx, tournamentId).find(
    (table) => table.tableName === FINAL_TABLE_NAME,
  );
  return finalTable ? ctx.games.get(finalTable.tableId) : undefined;
}

/**
 * Creates a shared MTT test context with setup/teardown.
 * Use `ctx.setup()` in beforeEach and `ctx.teardown()` in afterEach.
 * Access shared state via `ctx.games`, `ctx.manager`, etc.
 */
export function createMttContext() {
  const ctx = {
    /** @type {Map<string, import("../../src/backend/poker/game.js").Game>} */
    games: /** @type {any} */ (null),
    /** @type {ReturnType<typeof createMttManager>} */
    manager: /** @type {any} */ (null),
    /** @type {string[]} */
    tableBroadcasts: [],
    /** @type {string[]} */
    tournamentBroadcasts: [],
    /** @type {import("../../src/backend/mtt-seating.js").PlayerMovedEvent[]} */
    playerMoves: [],
    tickCount: 0,
    /** @type {Function[]} the ticks of the intervals the manager set */
    runningClocks: [],
    setup() {
      Store._reset();
      Store.initialize(":memory:");
      ctx.games = new Map();
      ctx.tableBroadcasts = [];
      ctx.tournamentBroadcasts = [];
      ctx.playerMoves = [];
      ctx.tickCount = 0;
      ctx.runningClocks = [];
      ctx.manager = createManager();
    },
    /**
     * Starts a new manager as a server that crashed would, from what the
     * tournaments saved as they changed.
     * @param {() => void} [whileStopped]
     */
    restart(whileStopped = () => {}) {
      whileStopped();
      ctx.games = new Map();
      ctx.manager = createManager();
      ctx.manager.restoreSavedTournaments();
    },
    teardown() {
      ctx.manager.close();
      Store.close();
    },
  };

  function createManager() {
    return createMttManager({
      games: ctx.games,
      broadcastTableState: (tableId) => ctx.tableBroadcasts.push(tableId),
      broadcastTournamentState: (tournamentId, playerMoves = []) => {
        ctx.tournamentBroadcasts.push(tournamentId);
        ctx.playerMoves.push(...playerMoves);
      },
      ensureTableTick: () => {},
      now: () =>
        `2026-03-14T00:00:${String(ctx.tickCount++).padStart(2, "0")}.000Z`,
      setIntervalFn: (tick) => {
        ctx.runningClocks.push(tick);
        return { unref() {} };
      },
      clearIntervalFn: () => {},
    });
  }
  return ctx;
}
