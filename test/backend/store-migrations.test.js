import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateStore } from "../../src/backend/store-migrations.js";

/** @param {string} columns - the last_hand_number and last_played_at definitions */
function migrateWithPlayerTables(columns) {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE player_tables (
      player_id TEXT NOT NULL,
      table_id TEXT NOT NULL,
      tournament_id TEXT,
      ${columns},
      PRIMARY KEY (player_id, table_id)
    )
  `);
  return () => migrateStore(database);
}

describe("store migrations", () => {
  it("refuses a column of the wrong type", () => {
    assert.throws(
      migrateWithPlayerTables(
        "last_hand_number TEXT NOT NULL DEFAULT 0, last_played_at TEXT NOT NULL",
      ),
      /player_tables.last_hand_number must be INTEGER/,
    );
  });

  it("refuses a column that allows nothing when it must hold a value", () => {
    assert.throws(
      migrateWithPlayerTables(
        "last_hand_number INTEGER NOT NULL DEFAULT 0, last_played_at TEXT",
      ),
      /player_tables.last_played_at must be NOT NULL/,
    );
  });
});
