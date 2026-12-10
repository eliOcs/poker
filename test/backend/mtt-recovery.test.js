import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import * as Store from "../../src/backend/store.js";
import { createMttManager } from "../../src/backend/mtt.js";
import { DEFAULT_ENTRY_PERIOD_LEVELS } from "../../src/backend/mtt-entry-policy.js";
import { DEFAULT_MAX_REBUYS } from "../../src/backend/mtt-rebuy-policy.js";
import {
  writeHandToFile,
  writeTournamentSummary,
} from "../../src/backend/poker/hand-history/io.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { entrantView, acceptedRebuys } from "./mtt-test-context.js";
import { finishedSummary } from "./finished-summary.js";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import { getAvatarRevision } from "../../src/backend/avatar.js";

let testDataDir;

/**
 * @param {string[]} playerIds
 * @param {{ small: number, big: number }} blinds
 */
function blindsThenFolds([small, big, ...others], blinds) {
  return [
    {
      action_number: 1,
      player_id: small,
      action: "Post SB",
      amount: blinds.small,
    },
    { action_number: 2, player_id: big, action: "Post BB", amount: blinds.big },
    ...[...others, small].map((playerId, index) => ({
      action_number: index + 3,
      player_id: playerId,
      action: "Fold",
    })),
  ];
}

/**
 * @param {string} tournamentId
 * @param {string} tableId
 * @param {string[]} playerIds
 * @param {Record<string, unknown>} [change]
 * @param {{ small: number, big: number }} [blinds] - in dollars
 */
async function writeTournamentTable(
  tournamentId,
  tableId,
  playerIds,
  change = {},
  blinds = { small: 25, big: 50 },
) {
  const hand = {
    spec_version: "1.4.7",
    site_name: "Pluton Poker",
    game_number: `${tableId}-7`,
    start_date_utc: "2026-04-01T12:30:00.000Z",
    game_type: "Holdem",
    bet_limit: { bet_type: "NL" },
    table_name: "Final Table",
    table_size: 6,
    dealer_seat: 1,
    small_blind_amount: blinds.small,
    big_blind_amount: blinds.big,
    ante_amount: 0,
    players: playerIds.map((id, index) => ({
      id,
      seat: index + 1,
      name: id,
      starting_stack: 5000,
    })),
    rounds: [
      { id: 1, street: "Preflop", actions: blindsThenFolds(playerIds, blinds) },
    ],
    pots: [
      {
        number: 0,
        amount: blinds.small + blinds.big,
        player_wins: [
          {
            player_id: playerIds[1],
            win_amount: blinds.small + blinds.big,
            contributed_rake: 0,
          },
        ],
      },
    ],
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
      flags: [],
      speed: { type: "Semi-Turbo", round_time: 900 },
    },
  };
  writeHandToFile(tableId, { ...hand, ...change });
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

/**
 * @param {string} tournamentId
 */
async function viewFinished(tournamentId) {
  await writeTournamentSummary(tournamentId, {
    ...finishedSummary(tournamentId),
    type: "MTT",
    flags: [],
  });
  const manager = createMttManager({ games: new Map() });
  try {
    return manager.getTournamentView(tournamentId, "p1");
  } finally {
    manager.close();
  }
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
      settings: { volume: 0.75, vibration: true, avatar: DEFAULT_AVATAR },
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
      flags: [],
      speed: { type: "sEmI-tUrBo", round_time: 900 },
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
    assert.deepEqual(view.currentPlayer, {
      isOwner: false,
      status: "eliminated",
      finishPosition: 2,
    });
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
    assert.equal(view.standings[0].name, "Winner");
    assert.equal(
      view.standings[0].avatarRevision,
      getAvatarRevision(DEFAULT_AVATAR),
    );
    assert.equal(view.standings[0].tableId, "table123");
    assert.equal(view.standings[0].netWinnings, 500);
    assert.deepEqual(view.standings[1], {
      playerId: "p2",
      name: "Runner Up",
      stack: 0,
      status: "eliminated",
      finishPosition: 2,
      netWinnings: -500,
    });
    assert.equal(view.maxRebuys, 0);
    assert.equal(view.speed, "semi-turbo");
    assert.equal(view.entryPeriodLevels, DEFAULT_ENTRY_PERIOD_LEVELS);
    assert.equal(view.entryPeriodOpen, false);
    assert.equal(acceptedRebuys(manager, "mtt123"), 0);

    manager.close();
  });

  it("rebuilds a re-entry tournament with the default re-entry limit, its re-entries and chips", async () => {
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
      flags: ["Re-Entry"],
      speed: { type: "unknown", round_time: 900 },
      prize_pool: 25,
      player_count: 3,
      rebuy_cost: 5,
      tournament_rebuys: [
        { player_name: "p1", rebuys: 1 },
        { player_name: "p3", rebuys: 1 },
      ],
      tournament_finishes_and_winnings: [
        {
          player_name: "p1",
          finish_position: 1,
          still_playing: false,
          prize: 25,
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

    assert.equal(view.maxRebuys, DEFAULT_MAX_REBUYS);
    assert.equal(view.speed, "semi-turbo");
    assert.equal(entrantView(manager, "mtt-rebuys", "p1").stack, 2_500_000);
    assert.equal(view.prizePool, 2_500);
    assert.equal(view.standings[0].netWinnings, 1_500);
    assert.equal(view.standings[1].netWinnings, -500);
    assert.equal(view.standings[2].netWinnings, -1_000);

    manager.close();
  });

  it("rebuilds the level of the tournament's last hand", async () => {
    await writeTournamentTable("mtt-level", "early", ["p1", "p2"], {
      start_date_utc: "2026-04-01T12:20:00.000Z",
    });
    await writeTournamentTable(
      "mtt-level",
      "final",
      ["p1", "p2"],
      {},
      { small: 75, big: 150 },
    );

    const view = await viewFinished("mtt-level");

    assert.equal(view.level, 3);
  });

  it("lists rebuilt tables in the order they opened", async () => {
    for (const [tableId, tableName, lastPlayedAt] of [
      ["c", "Table 10", "2026-04-01T12:10:00.000Z"],
      ["b", "Final Table", "2026-04-01T12:20:00.000Z"],
      ["a", "Table 2", "2026-04-01T12:30:00.000Z"],
    ]) {
      await writeTournamentTable("mtt-order", tableId, ["p1", "p2"], {
        table_name: tableName,
        start_date_utc: lastPlayedAt,
      });
    }

    const view = await viewFinished("mtt-order");

    assert.deepEqual(
      view.tables.map((table) => table.tableName),
      ["Table 2", "Table 10", "Final Table"],
    );
  });

  it("refuses to rebuild a tournament whose table numbers its hands wrongly", async () => {
    await writeTournamentTable("mtt-bad", "table789", ["p1", "p2"], {
      game_number: "table789-x",
    });

    await assert.rejects(
      viewFinished("mtt-bad"),
      /game_number table789-x does not belong to game table789/,
    );
  });

  for (const field of ["table_name", "start_date_utc"]) {
    it(`refuses to rebuild a tournament from a hand without its ${field}`, async () => {
      await writeTournamentTable("mtt-bad", "table789", ["p1", "p2"], {
        [field]: undefined,
      });

      await assert.rejects(viewFinished("mtt-bad"), /lacks its table or time/);
    });
  }

  it("finds no tournament without a multi-table summary", async () => {
    await writeTournamentSummary("sng1", finishedSummary("sng1"));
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
