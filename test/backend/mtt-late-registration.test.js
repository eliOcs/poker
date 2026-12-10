import * as Seat from "../../src/backend/poker/seat.js";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import * as Tournament from "../../src/shared/tournament.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import {
  countActivePlayers,
  countTournamentActivePlayers,
  openTables,
  createMttContext,
  createUser,
  getOpenFinalTable,
  tournamentView,
  entrantView,
} from "./mtt-test-context.js";
import { spectatorView } from "./poker/test-helpers.js";

function startTournament(ctx, options = {}) {
  const tournamentId = ctx.manager.createTournament({
    owner: createUser("owner", "Owner"),
    buyIn: 500,
    tableSize: 6,
    maxRebuys: 0,
    ...options,
  });
  ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
  ctx.manager.startTournament(tournamentId, "owner");
  return tournamentId;
}

describe("mtt late registration", () => {
  const ctx = createMttContext();
  beforeEach(() => ctx.setup());
  afterEach(() => ctx.teardown());

  it("admits, accounts for, and immediately seats an entrant while open", () => {
    const tournamentId = startTournament(ctx);
    const observerView = ctx.manager.getTournamentView(tournamentId, "p3");
    assert.equal(observerView.actions.canRegister, true);

    ctx.tableBroadcasts = [];
    ctx.tournamentBroadcasts = [];
    ctx.playerMoves = [];
    const view = ctx.manager.registerPlayer(
      tournamentId,
      createUser("p3", "Carol"),
    );
    assert.equal(view.currentPlayer.status, "seated");
    assert.deepEqual(
      view.entrants.map((entry) => entry.playerId),
      ["owner", "p2", "p3"],
    );
    assert.equal(view.prizePool, 1_500);
    assert.equal(
      view.standings.find((entry) => entry.playerId === "p3")?.netWinnings,
      -500,
    );
    assert.equal(
      entrantView(ctx.manager, tournamentId, "p3").stack,
      Tournament.INITIAL_STACK,
    );
    assert.deepEqual(ctx.tournamentBroadcasts, [tournamentId]);
    assert.deepEqual(
      ctx.playerMoves.map((move) => move.playerId),
      ["p3"],
    );
    assert.deepEqual(ctx.tableBroadcasts, [view.currentPlayer.tableId]);
  });

  it("preserves elapsed blinds and synchronizes revised future levels", () => {
    const tournamentId = startTournament(ctx);
    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    tournament.level = 4;
    const completedAndCurrent = tournament.blindLevels
      .slice(0, tournament.level)
      .map((level) => ({ ...level }));
    const oldDuration = tournament.durationMinutes;
    const table = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(table?.tournament?.kind === "mtt");

    ctx.tableBroadcasts = [];
    ctx.manager.registerPlayer(tournamentId, createUser("p3"));

    const lobby = tournamentView(ctx.manager, tournamentId);
    assert.deepEqual(
      lobby.blindLevels.slice(0, lobby.level),
      completedAndCurrent,
    );
    assert.ok(lobby.durationMinutes > oldDuration);
    assert.deepEqual(
      spectatorView(table).tournament.blindLevels,
      lobby.blindLevels,
    );
    assert.notStrictEqual(table.tournament.blindLevels, tournament.blindLevels);
    assert.deepEqual(ctx.tableBroadcasts, [table.id]);
  });

  it("queues an entrant while every table is mid-hand and seats them on retry", () => {
    const tournamentId = startTournament(ctx);
    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const table = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(table);
    table.hand.phase = "flop";

    ctx.tableBroadcasts = [];
    ctx.tournamentBroadcasts = [];
    ctx.playerMoves = [];
    const queuedView = ctx.manager.registerPlayer(
      tournamentId,
      createUser("p3", "Carol"),
    );

    assert.equal(queuedView.currentPlayer.status, "registered");
    assert.equal(queuedView.currentPlayer.tableId, undefined);
    assert.deepEqual(ctx.tableBroadcasts, [table.id]);
    assert.deepEqual(ctx.tournamentBroadcasts, [tournamentId]);
    assert.deepEqual(ctx.playerMoves, []);
    assert.throws(
      () => ctx.manager.unregisterPlayer(tournamentId, "p3", "p3"),
      /registration is closed/,
    );

    table.hand.phase = "waiting";
    ctx.manager.tickTournament(tournamentId);

    assert.equal(entrantView(ctx.manager, tournamentId, "p3").status, "seated");
    assert.equal(countActivePlayers(table), 3);
    assert.ok(ctx.playerMoves.some((move) => move.playerId === "p3"));
  });

  it("uses stable validation order and never readmits an eliminated entrant", () => {
    const missingGuest = createUser("guest");
    delete missingGuest.email;
    assert.throws(
      () => ctx.manager.registerPlayer("missing", missingGuest),
      /tournament not found/,
    );

    const tournamentId = startTournament(ctx);
    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const unsignedDuplicate = createUser("p2");
    delete unsignedDuplicate.email;
    assert.throws(
      () => ctx.manager.registerPlayer(tournamentId, unsignedDuplicate),
      /sign up required to register/,
    );

    const eliminated = tournament.entrants.get("p2");
    assert.ok(eliminated);
    eliminated.status = "eliminated";
    assert.throws(
      () => ctx.manager.registerPlayer(tournamentId, createUser("p2")),
      /player already registered/,
    );

    tournament.entryPeriodOpen = false;
    assert.throws(
      () => ctx.manager.registerPlayer(tournamentId, createUser("p3")),
      /registration is closed/,
    );
    tournament.status = "finished";
    assert.throws(
      () => ctx.manager.registerPlayer(tournamentId, createUser("p4")),
      /registration is closed/,
    );
  });

  it("disables late registration when the configured entry period is zero", () => {
    const tournamentId = startTournament(ctx, { entryPeriodLevels: 0 });

    const view = ctx.manager.getTournamentView(tournamentId, "p3");
    assert.equal(view.entryPeriodOpen, false);
    assert.equal(view.actions.canRegister, false);
    assert.throws(
      () => ctx.manager.registerPlayer(tournamentId, createUser("p3")),
      /registration is closed/,
    );
  });

  it("renames and grows a live final table without changing active participants", () => {
    const tournamentId = startTournament(ctx, { tableSize: 2 });
    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const originalFinalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(originalFinalTable);
    const originalId = originalFinalTable.id;
    const originalPlayers = originalFinalTable.seats
      .filter((seat) => !seat.empty)
      .map((seat) => seat.player.id);
    originalFinalTable.hand.phase = "turn";
    HandHistory.startHand(originalFinalTable);

    const view = ctx.manager.registerPlayer(
      tournamentId,
      createUser("p3", "Carol"),
    );

    const tablesAfterRegistration = openTables(ctx, tournamentId);
    assert.equal(tablesAfterRegistration.length, 2);
    assert.equal(tablesAfterRegistration[0].tableId, originalId);
    assert.equal(tablesAfterRegistration[0].tableName, "Table 1");
    assert.equal(originalFinalTable.tableName, "Table 1");
    assert.equal(
      HandHistory.captureHand(originalFinalTable).table_name,
      "Final Table",
    );
    HandHistory.startHand(originalFinalTable);
    assert.equal(
      HandHistory.captureHand(originalFinalTable).table_name,
      "Table 1",
    );
    assert.deepEqual(
      spectatorView(originalFinalTable)
        .seats.filter((seat) => !seat.empty)
        .map((seat) => seat.player.id),
      originalPlayers,
    );
    assert.equal(view.currentPlayer.status, "seated");
    assert.notEqual(view.currentPlayer.tableId, originalId);

    originalFinalTable.hand.phase = "waiting";
    ctx.manager.tickTournament(tournamentId);
    assert.deepEqual(
      openTables(ctx, tournamentId).map((table) => table.playerCount),
      [2, 1],
    );

    const bustedSeat = originalFinalTable.seats.find(
      (seat) => !seat.empty && seat.player.id === "p2",
    );
    assert.ok(bustedSeat && !bustedSeat.empty);
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);
    ctx.manager.handleHandFinalized(originalFinalTable);

    const newFinalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(newFinalTable);
    assert.notEqual(newFinalTable.id, originalId);
    assert.equal(countActivePlayers(newFinalTable), 2);
    assert.equal(openTables(ctx, tournamentId).length, 1);
  });

  it("creates as many tables as the growing field requires", () => {
    const tournamentId = startTournament(ctx, { tableSize: 2 });
    for (const id of ["p3", "p4", "p5", "p6", "p7"]) {
      ctx.manager.registerPlayer(tournamentId, createUser(id));
    }
    assert.equal(tournamentView(ctx.manager, tournamentId).entrants.length, 7);
    assert.equal(openTables(ctx, tournamentId).length, 4);
    assert.equal(countTournamentActivePlayers(ctx, tournamentId), 7);
  });

  it("counts a queued entrant in finish positions and blocks winner detection", () => {
    const tournamentId = startTournament(ctx);
    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const table = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(table);
    table.hand.phase = "river";
    ctx.manager.registerPlayer(tournamentId, createUser("p3", "Carol"));

    const bustedSeat = table.seats.find(
      (seat) => !seat.empty && seat.player.id === "p2",
    );
    assert.ok(bustedSeat && !bustedSeat.empty);
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);
    ctx.manager.handleHandFinalized(table);

    assert.equal(
      entrantView(ctx.manager, tournamentId, "p2").finishPosition,
      3,
    );
    assert.equal(
      entrantView(ctx.manager, tournamentId, "p3").status,
      "registered",
    );
    assert.equal(tournamentView(ctx.manager, tournamentId).status, "running");
    assert.equal(
      entrantView(ctx.manager, tournamentId, "owner").status,
      "seated",
    );
  });
});
