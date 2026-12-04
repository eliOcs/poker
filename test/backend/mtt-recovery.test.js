import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import * as Store from "../../src/backend/store.js";
import { createMttManager } from "../../src/backend/mtt.js";
import { DEFAULT_ENTRY_PERIOD_LEVELS } from "../../src/backend/mtt-entry-policy.js";
import {
  writeHandToFile,
  writeTournamentSummary,
} from "../../src/backend/poker/hand-history/io.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { entrantView, acceptedRebuys } from "./mtt-test-context.js";

let testDataDir;

/**
 * Writes a tournament table's last hand, numbered 7, and indexes its players.
 * @param {string} tournamentId
 * @param {string} tableId
 * @param {string[]} playerIds
 */
async function writeTournamentTable(tournamentId, tableId, playerIds) {
  const hand = {
    spec_version: "1.4.7",
    site_name: "Pluton Poker",
    game_number: `${tableId}-7`,
    start_date_utc: "2026-04-01T12:30:00.000Z",
    game_type: "Holdem",
    bet_limit: { bet_type: "NL" },
    table_name: "Final Table",
    table_size: 6,
    dealer_seat: 0,
    small_blind_amount: 0.25,
    big_blind_amount: 0.5,
    ante_amount: 0,
    players: playerIds.map((id, seat) => ({
      id,
      seat,
      name: id,
      starting_stack: 50,
    })),
    rounds: [{ id: 1, street: "Preflop", actions: [] }],
    pots: [],
    tournament: true,
    tournament_info: {
      tournament_number: tournamentId,
      name: "Recovered MTT",
      start_date_utc: "2026-04-01T12:00:00.000Z",
      currency: "USD",
      buyin_amount: 5,
      fee_amount: 0,
      initial_stack: 5000,
      type: "MTT",
      speed: { type: "Semi-Turbo", round_time: 15 },
    },
  };
  await writeHandToFile(tableId, hand);
  Store.recordPlayerTableActivity(
    playerIds.map((playerId) => ({
      playerId,
      tableId,
      tournamentId,
      lastHandNumber: 7,
      lastPlayedAt: hand.start_date_utc,
    })),
  );
}

describe("mtt recovery", () => {
  beforeEach(async () => {
    testDataDir = await createTempDataDir();
    process.env.DATA_DIR = testDataDir;
    Store._reset();
    Store.initialize();
  });

  afterEach(async () => {
    Store.close();
    if (existsSync(testDataDir)) {
      await rm(testDataDir, { recursive: true });
    }
    restoreDataDir();
  });

  it("rebuilds a finished tournament lobby from an OTS summary", async () => {
    Store.saveUser({
      id: "p1",
      name: "Winner",
      email: "winner@example.com",
      settings: { volume: 0.75, vibration: true },
    });
    Store.saveUser({
      id: "p2",
      name: "Runner Up",
      email: "runner@example.com",
      settings: { volume: 0.75, vibration: true },
    });

    await writeTournamentTable("mtt123", "table123", ["p1", "p2"]);

    await writeTournamentSummary("mtt123", {
      spec_version: "1.1.5",
      site_name: "Pluton Poker",
      tournament_number: "mtt123",
      tournament_name: "Recovered MTT",
      start_date_utc: "2026-04-01T12:00:00.000Z",
      end_date_utc: "2026-04-01T12:45:00.000Z",
      currency: "USD",
      buyin_amount: 5,
      fee_amount: 0,
      initial_stack: 5000,
      type: "MTT",
      flags: ["MTT"],
      speed: { type: "sEmI-tUrBo", round_time: 15 },
      prize_pool: 10,
      player_count: 2,
      tournament_finishes_and_winnings: [
        {
          player_name: "p1",
          finish_position: 1,
          still_playing: false,
          prize: 10,
        },
        {
          player_name: "p2",
          finish_position: 2,
          still_playing: false,
          prize: 0,
        },
      ],
    });

    const manager = createMttManager({ games: new Map() });
    assert.equal(manager.getTournament("mtt123"), null);

    const view = manager.getTournamentView("mtt123", "p2");

    assert.equal(view.status, "finished");
    assert.equal(view.name, "Recovered MTT");
    assert.equal(view.buyIn, 500);
    assert.equal(view.prizePool, 1000);
    assert.equal(view.currentPlayer.status, "eliminated");
    assert.equal(view.currentPlayer.tableId, "table123");
    assert.equal(view.currentPlayer.finishPosition, 2);
    assert.deepEqual(view.actions, {
      canRegister: false,
      canUnregister: false,
      canStart: false,
      canRename: false,
    });
    assert.deepEqual(view.tables, [
      {
        tableId: "table123",
        tableName: "Final Table",
        playerCount: 0,
        handNumber: 7,
        waiting: true,
        closed: true,
      },
    ]);
    assert.equal(view.standings[0].playerId, "p1");
    assert.equal(view.standings[0].tableId, "table123");
    assert.equal(view.standings[0].netWinnings, 500);
    assert.equal(view.standings[1].playerId, "p2");
    assert.equal(view.standings[1].tableId, "table123");
    assert.equal(view.standings[1].netWinnings, -500);
    assert.equal(view.maxRebuys, 0);
    assert.equal(view.speed, "semi-turbo");
    assert.equal(view.entryPeriodLevels, DEFAULT_ENTRY_PERIOD_LEVELS);
    assert.equal(view.entryPeriodOpen, false);
    assert.equal(acceptedRebuys(manager, "mtt123"), 0);

    manager.close();
  });

  it("recovers rebuy usage, accounting, and the enlarged chip total", async () => {
    await writeTournamentTable("mtt-rebuys", "table456", ["p1", "p2", "p3"]);
    await writeTournamentSummary("mtt-rebuys", {
      spec_version: "1.1.5",
      site_name: "Pluton Poker",
      tournament_number: "mtt-rebuys",
      tournament_name: "Recovered Rebuy MTT",
      start_date_utc: "2026-04-01T12:00:00.000Z",
      end_date_utc: "2026-04-01T12:45:00.000Z",
      currency: "USD",
      buyin_amount: 5,
      fee_amount: 0,
      initial_stack: 5000,
      type: "MTT",
      flags: ["MTT", "Re-Entry"],
      speed: { type: "unknown", round_time: 900 },
      prize_pool: 30,
      player_count: 3,
      rebuy_cost: 5,
      tournament_rebuys: [
        { player_name: "p1", rebuys: 1 },
        { player_name: "p3", rebuys: 2 },
      ],
      tournament_finishes_and_winnings: [
        {
          player_name: "p1",
          finish_position: 1,
          still_playing: false,
          prize: 30,
        },
        {
          player_name: "p2",
          finish_position: 2,
          still_playing: false,
          prize: 0,
        },
        {
          player_name: "p3",
          finish_position: 3,
          still_playing: false,
          prize: 0,
        },
      ],
    });

    const manager = createMttManager({ games: new Map() });
    const view = manager.getTournamentView("mtt-rebuys", "p1");

    assert.equal(view.maxRebuys, 2);
    assert.equal(view.speed, "semi-turbo");
    assert.equal(entrantView(manager, "mtt-rebuys", "p1").stack, 3_000_000);
    assert.equal(view.prizePool, 3_000);
    assert.equal(view.standings[0].netWinnings, 2_000);
    assert.equal(view.standings[1].netWinnings, -500);
    assert.equal(view.standings[2].netWinnings, -1_500);

    manager.close();
  });

  it("finds no tournament without a multi-table summary", async () => {
    await writeTournamentSummary("sng1", { type: "STT" });
    const manager = createMttManager({ games: new Map() });

    for (const tournamentId of ["sng1", "missing"]) {
      assert.throws(
        () => manager.getTournamentView(tournamentId, "p1"),
        /tournament not found/,
      );
    }

    manager.close();
  });
});
