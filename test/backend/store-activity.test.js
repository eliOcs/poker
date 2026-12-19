import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "assert";
import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import * as Store from "../../src/backend/store.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";

// Use unique directory per test to avoid parallel test conflicts
let testDataDir;

describe("store activity", function () {
  beforeEach(async function () {
    testDataDir = await createTempDataDir();
    process.env.DATA_DIR = testDataDir;
    Store._reset();
  });

  afterEach(async function () {
    Store.close();
    if (existsSync(testDataDir)) {
      await rm(testDataDir, { recursive: true });
    }
    restoreDataDir();
  });

  describe("player data migration", function () {
    it("migrates player table and tournament links between users", function () {
      Store.initialize();

      Store.recordPlayerTableActivity([
        {
          playerId: "guest",
          tableId: "t1",
          lastHandNumber: 1,
          lastPlayedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          playerId: "guest",
          tableId: "t2",
          lastHandNumber: 2,
          lastPlayedAt: "2026-01-02T00:00:00.000Z",
        },
      ]);
      Store.recordPlayerTournamentActivity([
        {
          playerId: "guest",
          tournamentId: "mtt1",
          lastTableId: "t2",
          lastHandNumber: 2,
          lastPlayedAt: "2026-01-02T00:00:00.000Z",
        },
      ]);

      Store.migratePlayerData("guest", "registered");

      assert.deepStrictEqual(Store.listPlayerTables("guest"), []);
      const tables = Store.listPlayerTables("registered");
      assert.strictEqual(tables.length, 2);
      assert.deepStrictEqual(tables.map((t) => t.tableId).sort(), ["t1", "t2"]);
      assert.deepStrictEqual(Store.listPlayerTournaments("guest"), []);
      assert.deepStrictEqual(
        Store.listPlayerTournaments("registered").map((t) => t.tournamentId),
        ["mtt1"],
      );
    });

    it("keeps the later activity when both players sat at a table", function () {
      Store.initialize();
      Store.recordPlayerTableActivity([
        {
          playerId: "guest",
          tableId: "t1",
          lastHandNumber: 7,
          lastPlayedAt: "2026-01-02T00:00:00.000Z",
        },
        {
          playerId: "registered",
          tableId: "t1",
          lastHandNumber: 3,
          lastPlayedAt: "2026-01-01T00:00:00.000Z",
        },
      ]);

      Store.migratePlayerData("guest", "registered");

      assert.deepStrictEqual(Store.listPlayerTables("registered"), [
        {
          tableId: "t1",
          lastHandNumber: 7,
          lastPlayedAt: "2026-01-02T00:00:00.000Z",
        },
      ]);
    });

    it("keeps the first finish when both players finished a chapter", function () {
      Store.initialize();
      Store.recordChapterFinished("guest", "a", "2026-01-01T00:00:00.000Z");
      Store.recordChapterFinished("guest", "b", "2026-01-03T00:00:00.000Z");
      Store.recordChapterFinished(
        "registered",
        "b",
        "2026-01-02T00:00:00.000Z",
      );
      Store.recordChapterFinished(
        "registered",
        "b",
        "2026-01-04T00:00:00.000Z",
      );

      Store.migratePlayerData("guest", "registered");

      assert.deepStrictEqual(Store.listFinishedChapters("guest"), []);
      const database = new DatabaseSync(`${testDataDir}/poker.db`);
      assert.deepStrictEqual(
        database
          .prepare(
            "SELECT chapter, completed_at FROM learn_progress WHERE player_id = 'registered' ORDER BY chapter",
          )
          .all()
          .map((row) => ({ ...row })),
        [
          { chapter: "a", completed_at: "2026-01-01T00:00:00.000Z" },
          { chapter: "b", completed_at: "2026-01-02T00:00:00.000Z" },
        ],
      );
      database.close();
    });

    it("refuses activity rows that are not whole hand numbers", function () {
      Store.initialize();
      const activity = {
        playerId: "p1",
        lastHandNumber: 1.5,
        lastPlayedAt: "2026-01-01T00:00:00.000Z",
      };
      Store.recordPlayerTableActivity([{ ...activity, tableId: "t1" }]);
      Store.recordPlayerTournamentActivity([
        { ...activity, tournamentId: "mtt1", lastTableId: "t1" },
      ]);

      assert.throws(() => Store.listPlayerTables("p1"));
      assert.throws(() => Store.listPlayerTournaments("p1"));
    });

    it("throws when migrating player data to the same user id", function () {
      Store.initialize();

      assert.throws(
        () => Store.migratePlayerData("guest", "guest"),
        /same player id/,
      );
    });
  });

  describe("recordHandActivity", function () {
    it("records table and tournament activity together", function () {
      Store.initialize();

      Store.recordHandActivity(
        [
          {
            playerId: "player-1",
            tableId: "table-1",
            tournamentId: "tournament-1",
            lastHandNumber: 3,
            lastPlayedAt: "2026-01-03T00:00:00.000Z",
          },
        ],
        [
          {
            playerId: "player-1",
            tournamentId: "tournament-1",
            lastTableId: "table-1",
            lastHandNumber: 3,
            lastPlayedAt: "2026-01-03T00:00:00.000Z",
          },
        ],
      );

      assert.strictEqual(Store.listPlayerTables("player-1").length, 1);
      assert.strictEqual(Store.listPlayerTournaments("player-1").length, 1);
    });

    it("rolls back all activity when an update fails", function () {
      Store.initialize();

      assert.throws(() =>
        Store.recordHandActivity(
          [
            {
              playerId: "player-1",
              tableId: "table-1",
              lastHandNumber: 3,
              lastPlayedAt: "2026-01-03T00:00:00.000Z",
            },
          ],
          [
            {
              playerId: "player-1",
              tournamentId: "tournament-1",
              lastTableId: "table-1",
              lastHandNumber: /** @type {any} */ (null),
              lastPlayedAt: "2026-01-03T00:00:00.000Z",
            },
          ],
        ),
      );

      assert.deepStrictEqual(Store.listPlayerTables("player-1"), []);
      assert.deepStrictEqual(Store.listPlayerTournaments("player-1"), []);
    });
  });
});
