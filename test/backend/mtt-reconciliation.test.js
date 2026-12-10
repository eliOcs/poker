import * as Seat from "../../src/backend/poker/seat.js";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import {
  createMttContext,
  createUser,
  entrantView,
  getOpenFinalTable,
  openTables,
  tablesClosed,
  tournamentView,
} from "./mtt-test-context.js";
import { spectatorView } from "./poker/test-helpers.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/**
 * @param {ReturnType<typeof createMttContext>} ctx
 */
function startThreePlayerTournament(ctx) {
  const tournamentId = ctx.manager.createTournament({
    owner: createUser("owner", "Owner"),
    buyIn: 500,
    tableSize: 2,
    maxRebuys: 0,
  });
  ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
  ctx.manager.registerPlayer(tournamentId, createUser("p3", "Carol"));
  ctx.manager.startTournament(tournamentId, "owner");

  const tournament = ctx.manager.getTournament(tournamentId);
  assert.ok(tournament);
  const sourceTable = ctx.games.get(tournament.tables[0].tableId);
  const destinationTable = ctx.games.get(tournament.tables[1].tableId);
  assert.ok(sourceTable);
  assert.ok(destinationTable);

  return { tournamentId, tournament, sourceTable, destinationTable };
}

/**
 * @param {ReturnType<typeof createMttContext>} ctx
 */
function resetBroadcasts(ctx) {
  ctx.tableBroadcasts = [];
  ctx.tournamentBroadcasts = [];
  ctx.playerMoves = [];
}

describe("mtt-manager reconciliation", () => {
  const ctx = createMttContext();
  beforeEach(() => ctx.setup());
  afterEach(() => ctx.teardown());

  it("broadcasts each reconciliation entry path exactly once", () => {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
    });
    for (const id of ["p2", "p3", "p4", "p5", "p6", "p7"]) {
      ctx.manager.registerPlayer(
        tournamentId,
        createUser(id, id.toUpperCase()),
      );
    }
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const tableIds = tournament.tables.map((table) => table.tableId);
    const firstTable = ctx.games.get(tableIds[0]);
    assert.ok(firstTable);

    resetBroadcasts(ctx);
    ctx.manager.handleHandFinalized(firstTable);

    assert.deepEqual(ctx.tableBroadcasts, [firstTable.id]);
    assert.deepEqual(ctx.tournamentBroadcasts, [tournamentId]);
    assert.deepEqual(ctx.playerMoves, []);

    resetBroadcasts(ctx);
    ctx.manager.tickTournament(tournamentId);

    assert.deepEqual(ctx.tableBroadcasts, tableIds);
    assert.deepEqual(ctx.tournamentBroadcasts, [tournamentId]);
    assert.deepEqual(ctx.playerMoves, []);
  });

  it("does not detect a winner from transient mid-hand stacks on a tick", () => {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
    });
    ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const table = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(table);
    const allInSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        table.seats[1]
      );
    allInSeat.stack = 0;
    table.hand.phase = "turn";

    ctx.manager.tickTournament(tournamentId);

    assert.equal(tournamentView(ctx.manager, tournamentId).status, "running");
    assert.equal(spectatorView(table).tournament?.winner, undefined);
  });

  it("forwards final-table moves once after hand finalization", () => {
    const { tournamentId, sourceTable, destinationTable } =
      startThreePlayerTournament(ctx);
    const bustedSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        sourceTable.seats[1]
      );
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);

    resetBroadcasts(ctx);
    ctx.manager.handleHandFinalized(sourceTable);

    const finalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(finalTable);
    assert.deepEqual(ctx.tableBroadcasts, [
      sourceTable.id,
      finalTable.id,
      destinationTable.id,
    ]);
    assert.deepEqual(ctx.tournamentBroadcasts, [tournamentId]);
    assert.equal(ctx.playerMoves.length, 2);
    assert.ok(ctx.playerMoves.every((move) => move.tableId === finalTable.id));
    assert.equal(
      new Set(ctx.playerMoves.map((move) => move.playerId)).size,
      ctx.playerMoves.length,
    );
  });

  it("forwards deferred final-table moves while refreshing only the open table", () => {
    const { tournamentId, sourceTable, destinationTable } =
      startThreePlayerTournament(ctx);
    const bustedSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        sourceTable.seats[1]
      );
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);

    destinationTable.hand.phase = "flop";
    ctx.manager.handleHandFinalized(sourceTable);
    destinationTable.hand.phase = "waiting";

    resetBroadcasts(ctx);
    ctx.manager.tickTournament(tournamentId);

    const finalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(finalTable);
    assert.deepEqual(ctx.tableBroadcasts, [finalTable.id]);
    assert.deepEqual(ctx.tournamentBroadcasts, [tournamentId]);
    assert.equal(ctx.playerMoves.length, 2);
    assert.ok(ctx.playerMoves.every((move) => move.tableId === finalTable.id));
  });

  it("breaks the smallest table into the others while several tables remain", () => {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
      maxRebuys: 0,
    });
    for (let i = 2; i <= 13; i++) {
      ctx.manager.registerPlayer(tournamentId, createUser(`p${i}`));
    }
    ctx.manager.startTournament(tournamentId, "owner");
    assert.deepEqual(
      openTables(ctx, tournamentId).map((table) => table.playerCount),
      [5, 4, 4],
    );

    const startingTables = openTables(ctx, tournamentId);
    const game = ctx.games.get(startingTables[0].tableId);
    assert.ok(game);
    const bustedSeat = game.seats.find(
      (seat) => !seat.empty && seat.player.id !== "owner",
    );
    assert.ok(bustedSeat && !bustedSeat.empty);
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);
    const remainingPlayersByTable = new Map(
      startingTables.map(({ tableId }) => [
        tableId,
        spectatorView(ctx.games.get(tableId))
          .seats.filter((seat) => !seat.empty && seat.stack > 0)
          .map((seat) => seat.player.id),
      ]),
    );

    ctx.manager.handleHandFinalized(game);

    assert.equal(
      tablesClosed(ctx, tournamentId).filter((closed) => closed).length,
      1,
    );
    assert.deepEqual(
      openTables(ctx, tournamentId).map((table) => table.playerCount),
      [6, 6],
    );
    assert.equal(getOpenFinalTable(ctx, tournamentId), undefined);
    const brokenTable = tournamentView(ctx.manager, tournamentId).tables.find(
      (table) => table.closed,
    );
    assert.ok(brokenTable);
    const openTableIds = openTables(ctx, tournamentId).map(
      (table) => table.tableId,
    );
    const movedPlayers = remainingPlayersByTable.get(brokenTable.tableId);
    assert.equal(movedPlayers?.length, 4);
    for (const playerId of movedPlayers) {
      const entrant = entrantView(ctx.manager, tournamentId, playerId);
      assert.equal(entrant.status, "seated");
      assert.ok(entrant.tableId);
      assert.ok(openTableIds.includes(entrant.tableId));
    }
  });

  function startThreeTablesReadyToBreak() {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
      maxRebuys: 0,
    });
    for (let i = 2; i <= 13; i++) {
      ctx.manager.registerPlayer(tournamentId, createUser(`p${i}`));
    }
    ctx.manager.startTournament(tournamentId, "owner");
    const [first, second, third] = openTables(ctx, tournamentId).map(
      ({ tableId }) =>
        /** @type {import("../../src/backend/poker/game.js").Game} */ (
          ctx.games.get(tableId)
        ),
    );
    const bustedSeat = first.seats.find(
      (seat) => !seat.empty && seat.player.id !== "owner",
    );
    assert.ok(bustedSeat && !bustedSeat.empty);
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);
    return { tournamentId, tables: [first, second, third] };
  }

  it("waits until the other tables can take every player before breaking a table", () => {
    const { tournamentId, tables } = startThreeTablesReadyToBreak();
    const [first, second, third] = tables;
    second.pendingHandHistory = [];
    third.pendingHandHistory = [];

    ctx.manager.handleHandFinalized(first);

    assert.deepEqual(tablesClosed(ctx, tournamentId), [false, false, false]);

    delete second.pendingHandHistory;
    ctx.manager.handleHandFinalized(second);

    assert.deepEqual(tablesClosed(ctx, tournamentId), [false, false, false]);

    delete third.pendingHandHistory;
    ctx.manager.handleHandFinalized(third);

    assert.deepEqual(tablesClosed(ctx, tournamentId), [true, false, false]);
    assert.deepEqual(
      openTables(ctx, tournamentId).map((table) => table.playerCount),
      [6, 6],
    );
  });

  it("breaks no table on a tick while every table plays or records a hand", () => {
    const { tournamentId, tables } = startThreeTablesReadyToBreak();
    const [first, second, third] = tables;
    second.pendingHandHistory = [];
    third.pendingHandHistory = [];
    ctx.manager.handleHandFinalized(first);
    first.hand.phase = "preflop";

    ctx.manager.tickTournament(tournamentId);

    assert.deepEqual(tablesClosed(ctx, tournamentId), [false, false, false]);
  });

  it("logs a tournament summary it could not write", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const dir = await mkdtemp(join(tmpdir(), "mtt-summary-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, "file"), "");
    const originalDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = join(dir, "file", "data");
    t.after(() => {
      process.env.DATA_DIR = originalDataDir;
    });
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 2,
      maxRebuys: 0,
    });
    ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
    ctx.manager.startTournament(tournamentId, "owner");
    const [table] = openTables(ctx, tournamentId).map(({ tableId }) =>
      ctx.games.get(tableId),
    );
    assert.ok(table);
    for (const seat of table.seats) {
      if (!seat.empty && seat.player.id === "p2") seat.stack = 0;
    }

    const summaryWriteFailed = () =>
      errors.mock.calls.some((call) =>
        String(call.arguments[0]).includes("mtt summary write failed"),
      );

    ctx.manager.handleHandFinalized(table);
    for (let i = 0; i < 100 && !summaryWriteFailed(); i += 1) {
      await delay(10);
    }

    assert.ok(summaryWriteFailed());
  });
});
