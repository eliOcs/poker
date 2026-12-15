import * as Seat from "../../src/backend/poker/seat.js";
import { beforeEach, afterEach, describe, it } from "node:test";
import assert from "node:assert";
import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { readTournamentSummary } from "../../src/backend/poker/hand-history/io.js";
import {
  createUser,
  openTables,
  tablesClosed,
  countActivePlayers,
  countTournamentActivePlayers,
  getOpenFinalTable,
  FINAL_TABLE_NAME,
  createMttContext,
  tournamentView,
  entrantView,
} from "./mtt-test-context.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import {
  seatView,
  spectatorView,
  ticksUntilNextHandIsDue,
} from "./poker/test-helpers.js";

async function waitForTournamentSummary(tournamentId) {
  for (let i = 0; i < 20; i += 1) {
    const summary = await readTournamentSummary(tournamentId);
    if (summary) return summary;
    await delay(5);
  }
  return null;
}

/**
 * @param {ReturnType<typeof createMttContext>} ctx
 * @param {import("../../src/backend/poker/game.js").Game} game
 */
function reachNextHandBoundary(ctx, game) {
  let finishedHands = 0;
  PokerGame.startHandAfterCountdown(game, (message) => {
    if (message.type === "handEnded") {
      finishedHands++;
      ctx.manager.handleHandFinalized(game);
    }
    return { recipients: 0, maxPayloadBytes: 0 };
  });
  assert.equal(
    finishedHands,
    1,
    "the finished hand should reach the tournament",
  );
}

/**
 * @param {ReturnType<typeof createMttContext>} ctx
 * @param {number} tableSize
 */
function createNoRebuyTournament(ctx, tableSize) {
  return ctx.manager.createTournament({
    owner: createUser("owner", "Owner"),
    buyIn: 500,
    tableSize,
    maxRebuys: 0,
  });
}

describe("mtt-manager table collapse", () => {
  const ctx = createMttContext();
  beforeEach(() => ctx.setup());
  afterEach(() => ctx.teardown());

  it("breaks small tables, moves players deterministically, and detects the winner", () => {
    const tournamentId = createNoRebuyTournament(ctx, 2);
    ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
    ctx.manager.registerPlayer(tournamentId, createUser("p3", "Carol"));
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const sourceTable = ctx.games.get(tournament.tables[0].tableId);
    const destinationTable = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(sourceTable);
    assert.ok(destinationTable);
    assert.equal(countActivePlayers(sourceTable), 2);
    assert.equal(countActivePlayers(destinationTable), 1);

    const bustedSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        sourceTable.seats[1]
      );
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);

    ctx.manager.handleHandFinalized(sourceTable);
    const bustedEntrant = entrantView(
      ctx.manager,
      tournamentId,
      bustedSeat.player.id,
    );
    assert.equal(bustedEntrant.status, "eliminated");
    assert.equal(bustedEntrant.finishPosition, 3);
    assert.deepEqual(tablesClosed(ctx, tournamentId), [true, true, false]);
    const finalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(finalTable);
    assert.equal(finalTable.tableName, FINAL_TABLE_NAME);
    assert.ok(
      ctx.playerMoves.some(
        (move) => move.playerId === "owner" && move.tableId === finalTable.id,
      ),
    );
    assert.equal(spectatorView(sourceTable).hand.phase, "waiting");
    assert.equal(spectatorView(sourceTable).hand.actingSeat, undefined);
    assert.throws(() => ticksUntilNextHandIsDue(sourceTable), /never came due/);
    assert.equal(countActivePlayers(sourceTable), 0);
    assert.ok(spectatorView(sourceTable).seats.every((seat) => seat.empty));
    assert.equal(countActivePlayers(destinationTable), 0);
    assert.equal(countActivePlayers(finalTable), 2);

    ctx.tableBroadcasts = [];
    ctx.manager.tickTournament(tournamentId);
    assert.deepStrictEqual(ctx.tableBroadcasts, [finalTable.id]);

    const finalBustSeatIndex = finalTable.seats.findIndex(
      (seat) => !seat.empty && seat.player.id !== "owner",
    );
    assert.notEqual(finalBustSeatIndex, -1);
    const finalBustSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        finalTable.seats[finalBustSeatIndex]
      );
    finalBustSeat.stack = 0;
    Seat.sitOut(finalBustSeat);
    finalTable.actionClock.waitTicks = 15;
    finalTable.actionClock.countdownTicks = 59;

    ctx.manager.handleHandFinalized(finalTable);
    const lobby = tournamentView(ctx.manager, tournamentId);
    const ownerEntrant = entrantView(ctx.manager, tournamentId, "owner");
    assert.equal(lobby.status, "finished");
    assert.equal(lobby.entryPeriodOpen, false);
    assert.equal(ownerEntrant.status, "winner");
    assert.equal(ownerEntrant.finishPosition, 1);
    const places = finalTable.tableLog.flatMap((entry) =>
      entry.kind === "place" ? [`${entry.name} ${entry.place}`] : [],
    );
    assert.deepEqual(places, [`${finalBustSeat.player.name} 2`, "Owner 1"]);
    assert.equal(
      entrantView(ctx.manager, tournamentId, finalBustSeat.player.id)
        .finishPosition,
      2,
    );
    assert.equal(
      spectatorView(finalTable).tournament?.winner,
      ownerEntrant.seatIndex,
    );
    assert.deepEqual(tablesClosed(ctx, tournamentId), [true, true, true]);
    assert.equal(spectatorView(finalTable).hand.actingTicks, 0);
    assert.equal(spectatorView(finalTable).hand.clockRemaining, undefined);

    ctx.manager.syncUser(createUser("owner", "Champion"));
    assert.equal(
      seatView(finalTable, ownerEntrant.seatIndex).player?.name,
      "Champion",
    );
  });

  it("writes a tournament summary when an MTT finishes", async () => {
    const dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    try {
      const tournamentId = createNoRebuyTournament(ctx, 6);
      ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
      ctx.manager.startTournament(tournamentId, "owner");

      const tournament = ctx.manager.getTournament(tournamentId);
      assert.ok(tournament);
      const table = ctx.games.get(tournament.tables[0].tableId);
      assert.ok(table);

      const bustedSeat =
        /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
          table.seats[1]
        );
      bustedSeat.stack = 0;
      Seat.sitOut(bustedSeat);

      ctx.manager.handleHandFinalized(table);

      const summary = await waitForTournamentSummary(tournamentId);
      assert.ok(summary);
      assert.equal(summary.tournament_number, tournamentId);
      assert.equal(summary.tournament_name, "Multi-Table Tournament");
      assert.equal(summary.type, "MTT");
      assert.deepEqual(summary.flags, []);
      assert.equal(summary.buyin_amount, 500);
      assert.equal(summary.prize_pool, 1000);
      assert.deepEqual(summary.tournament_finishes_and_winnings, [
        {
          player_name: "owner",
          finish_position: 1,
          still_playing: false,
          prize: 1000,
        },
        {
          player_name: "p2",
          finish_position: 2,
          still_playing: false,
          prize: 0,
        },
      ]);
    } finally {
      restoreDataDir();
      if (existsSync(dataDir)) {
        await rm(dataDir, { recursive: true });
      }
    }
  });

  it("retries table collapse on tick when destination was mid-hand during handleHandFinalized", () => {
    const tournamentId = createNoRebuyTournament(ctx, 2);
    ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
    ctx.manager.registerPlayer(tournamentId, createUser("p3", "Carol"));
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const sourceTable = ctx.games.get(tournament.tables[0].tableId);
    const destTable = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(sourceTable);
    assert.ok(destTable);
    assert.equal(countActivePlayers(sourceTable), 2);
    assert.equal(countActivePlayers(destTable), 1);

    const bustedSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        sourceTable.seats[1]
      );
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);

    // Destination table is mid-hand — collapse cannot happen yet
    destTable.hand.phase = "flop";
    ctx.manager.handleHandFinalized(sourceTable);

    assert.equal(
      tournamentView(ctx.manager, tournamentId).tables[0].closed,
      false,
    );
    assert.equal(countActivePlayers(sourceTable), 1);

    destTable.hand.phase = "waiting";
    ctx.manager.tickTournament(tournamentId);

    const finalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(finalTable);
    assert.equal(finalTable.tableName, FINAL_TABLE_NAME);
    assert.deepEqual(tablesClosed(ctx, tournamentId), [true, true, false]);
    assert.equal(countActivePlayers(sourceTable), 0);
    assert.equal(countActivePlayers(destTable), 0);
    assert.equal(countActivePlayers(finalTable), 2);
  });

  it("keeps chip-positive MTT entrants alive even if their seat is sitting out", () => {
    const tournamentId = createNoRebuyTournament(ctx, 2);
    ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
    ctx.manager.registerPlayer(tournamentId, createUser("p3", "Carol"));
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const mainTable = ctx.games.get(tournament.tables[0].tableId);
    const sideTable = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(mainTable);
    assert.ok(sideTable);

    const disconnectedSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        sideTable.seats[0]
      );
    Seat.sitOut(disconnectedSeat);
    const disconnectedStack = seatView(sideTable, 0).stack;

    const bustedSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        mainTable.seats[1]
      );
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);

    ctx.manager.handleHandFinalized(mainTable);
    const ownerEntrant = entrantView(ctx.manager, tournamentId, "owner");
    const p3Entrant = entrantView(ctx.manager, tournamentId, "p3");
    assert.equal(tournamentView(ctx.manager, tournamentId).status, "running");
    assert.equal(ownerEntrant.status, "seated");
    assert.equal(ownerEntrant.finishPosition, undefined);
    assert.equal(p3Entrant.status, "seated");
    assert.equal(p3Entrant.finishPosition, undefined);
    assert.equal(p3Entrant.stack, disconnectedStack);
    assert.equal(
      entrantView(ctx.manager, tournamentId, bustedSeat.player.id)
        .finishPosition,
      3,
    );
  });

  it("empties busted MTT seats while preserving the player's finish position", () => {
    const tournamentId = createNoRebuyTournament(ctx, 6);
    for (let i = 2; i <= 11; i++) {
      ctx.manager.registerPlayer(
        tournamentId,
        createUser(`p${i}`, `Player ${i}`),
      );
    }
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);

    const table = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(table);

    const bustedSeatIndex = table.seats.findIndex(
      (seat) => !seat.empty && seat.player.id !== "owner",
    );
    assert.notEqual(bustedSeatIndex, -1);

    const bustedSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        table.seats[bustedSeatIndex]
      );
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);

    ctx.manager.handleHandFinalized(table);

    assert.equal(seatView(table, bustedSeatIndex).empty, true);

    const bustedView = ctx.manager.getTournamentView(
      tournamentId,
      bustedSeat.player.id,
    );
    assert.equal(bustedView.currentPlayer.status, "eliminated");
    assert.equal(bustedView.currentPlayer.finishPosition, 11);
  });

  it("waits for destination history to reach its next-hand boundary before collapsing tables", () => {
    const tournamentId = createNoRebuyTournament(ctx, 2);
    ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
    ctx.manager.registerPlayer(tournamentId, createUser("p3", "Carol"));
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const tableA = ctx.games.get(tournament.tables[0].tableId);
    const tableB = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(tableA);
    assert.ok(tableB);
    assert.equal(countActivePlayers(tableA), 2);
    assert.equal(countActivePlayers(tableB), 1);

    const bustedSeat =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        tableA.seats[1]
      );
    bustedSeat.stack = 0;
    Seat.sitOut(bustedSeat);

    tableB.pendingHandHistory = [
      { potAmount: 100, awards: [{ seat: 0, amount: 100 }] },
    ];
    tableB.hand.phase = "waiting";
    tableB.countdown = 4;

    ctx.manager.handleHandFinalized(tableA);
    assert.deepEqual(tablesClosed(ctx, tournamentId), [false, false]);

    reachNextHandBoundary(ctx, tableB);
    assert.deepEqual(tablesClosed(ctx, tournamentId), [true, true, false]);
    const finalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(finalTable);
    assert.equal(countActivePlayers(tableA), 0);
    assert.equal(countActivePlayers(tableB), 0);
    assert.equal(countActivePlayers(finalTable), 2);
  });

  it("suppresses countdowns on waiting tables until pending rebalance completes", () => {
    const tournamentId = createNoRebuyTournament(ctx, 6);
    for (let i = 2; i <= 7; i++) {
      ctx.manager.registerPlayer(
        tournamentId,
        createUser(`p${i}`, `Player ${i}`),
      );
    }
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    assert.equal(tournamentView(ctx.manager, tournamentId).tables.length, 2);

    const tableA = ctx.games.get(tournament.tables[0].tableId);
    const tableB = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(tableA);
    assert.ok(tableB);
    const tableAPlayers = countActivePlayers(tableA);
    const tableBPlayers = countActivePlayers(tableB);
    assert.equal(tableAPlayers + tableBPlayers, 7);

    let busted = 0;
    for (const seat of tableA.seats) {
      if (!seat.empty && seat.player.id !== "owner" && busted < 2) {
        seat.stack = 0;
        Seat.sitOut(seat);
        busted++;
      }
    }
    assert.equal(busted, 2);
    assert.ok(countActivePlayers(tableA) >= 2, "table A still has 2+ players");

    tableB.hand.phase = "flop";
    ctx.manager.handleHandFinalized(tableA);
    assert.throws(() => ticksUntilNextHandIsDue(tableA), /never came due/);
    assert.deepEqual(tablesClosed(ctx, tournamentId), [false, false]);

    tableB.hand.phase = "waiting";
    ctx.manager.handleHandFinalized(tableB);
    const finalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(finalTable);
    assert.deepEqual(tablesClosed(ctx, tournamentId), [true, true, false]);
    assert.equal(countTournamentActivePlayers(ctx, tournamentId), 5);
    assert.equal(countActivePlayers(finalTable), 5);
  });

  it("freezes other waiting tables when hand finalization arrives after the busted table already restarted", () => {
    const tournamentId = createNoRebuyTournament(ctx, 6);
    for (let i = 2; i <= 7; i++) {
      ctx.manager.registerPlayer(
        tournamentId,
        createUser(`p${i}`, `Player ${i}`),
      );
    }
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);

    const tableA = ctx.games.get(tournament.tables[0].tableId);
    const tableB = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(tableA);
    assert.ok(tableB);
    assert.equal(countActivePlayers(tableA), 4);
    assert.equal(countActivePlayers(tableB), 3);

    let busted = 0;
    for (const seat of tableA.seats) {
      if (!seat.empty && seat.player.id !== "owner" && busted < 1) {
        seat.stack = 0;
        Seat.sitOut(seat);
        busted++;
      }
    }
    assert.equal(busted, 1);
    assert.equal(countActivePlayers(tableA) + countActivePlayers(tableB), 6);

    tableA.hand.phase = "preflop";
    delete tableA.countdown;
    tableB.hand.phase = "waiting";
    tableB.countdown = 2;

    ctx.manager.handleHandFinalized(tableA);
    assert.throws(() => ticksUntilNextHandIsDue(tableB), /never came due/);

    tableA.hand.phase = "waiting";
    ctx.manager.tickTournament(tournamentId);
    const finalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(finalTable);
    assert.deepEqual(tablesClosed(ctx, tournamentId), [true, true, false]);
    assert.equal(countTournamentActivePlayers(ctx, tournamentId), 6);
    assert.equal(countActivePlayers(finalTable), 6);
  });

  it("collapses a busted table when its history reaches the next-hand boundary", () => {
    const tournamentId = createNoRebuyTournament(ctx, 6);
    for (let i = 2; i <= 7; i++) {
      ctx.manager.registerPlayer(
        tournamentId,
        createUser(`p${i}`, `Player ${i}`),
      );
    }
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);

    const tableA = ctx.games.get(tournament.tables[0].tableId);
    const tableB = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(tableA);
    assert.ok(tableB);
    assert.equal(countActivePlayers(tableA), 4);
    assert.equal(countActivePlayers(tableB), 3);

    let busted = 0;
    for (const seat of tableA.seats) {
      if (!seat.empty && seat.player.id !== "owner" && busted < 1) {
        seat.stack = 0;
        Seat.sitOut(seat);
        busted++;
      }
    }
    assert.equal(busted, 1);
    assert.equal(countActivePlayers(tableA) + countActivePlayers(tableB), 6);

    tableA.hand.phase = "waiting";
    tableA.countdown = 4;
    tableA.pendingHandHistory = [
      { potAmount: 100, awards: [{ seat: 0, amount: 100 }] },
    ];
    tableB.hand.phase = "waiting";
    tableB.countdown = 2;

    ctx.manager.tickTournament(tournamentId);
    assert.equal(openTables(ctx, tournamentId).length, 2);

    reachNextHandBoundary(ctx, tableA);
    const finalTable = getOpenFinalTable(ctx, tournamentId);
    assert.ok(finalTable);
    assert.deepEqual(tablesClosed(ctx, tournamentId), [true, true, false]);
    assert.equal(countTournamentActivePlayers(ctx, tournamentId), 6);
    assert.equal(countActivePlayers(finalTable), 6);
  });

  it("reuses newly-eliminated seats before balancing waiting tables", () => {
    const tournamentId = createNoRebuyTournament(ctx, 6);
    for (let i = 2; i <= 12; i++) {
      ctx.manager.registerPlayer(
        tournamentId,
        createUser(`p${i}`, `Player ${i}`),
      );
    }
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);

    const tableA = ctx.games.get(tournament.tables[0].tableId);
    const tableB = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(tableA);
    assert.ok(tableB);
    assert.equal(countActivePlayers(tableA), 6);
    assert.equal(countActivePlayers(tableB), 6);

    let busted = 0;
    for (const seat of tableA.seats) {
      if (!seat.empty && seat.player.id !== "owner" && busted < 2) {
        seat.stack = 0;
        Seat.sitOut(seat);
        busted++;
      }
    }
    assert.equal(busted, 2);

    tableA.hand.phase = "waiting";
    tableA.countdown = 4;
    tableA.pendingHandHistory = [
      { potAmount: 100, awards: [{ seat: 0, amount: 100 }] },
    ];
    tableB.hand.phase = "waiting";
    tableB.countdown = 2;

    ctx.manager.tickTournament(tournamentId);

    reachNextHandBoundary(ctx, tableA);

    assert.equal(countActivePlayers(tableA), 5);
    assert.equal(countActivePlayers(tableB), 5);
  });
});
