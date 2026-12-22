/* eslint-disable no-restricted-syntax -- SQLite uses null for absent column values at the database boundary. */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import * as logger from "./logger.js";
import { migrateStore } from "./store-migrations.js";
import { runInTransaction } from "./sqlite-transaction.js";
import * as z from "zod";
import { UserSettings } from "./user.js";
import { getDataDir } from "./poker/hand-history/io.js";

/**
 * @typedef {import('./user.js').User} User
 * @typedef {import('./id.js').Id} Id
 * @typedef {{ id: Id, name?: string, email?: string, settings: UserSettings }} SaveUserInput
 * @typedef {z.output<typeof UserProfileRow>} UserProfile
 * @typedef {{ playerId: Id, tableId: Id, tournamentId?: Id, lastHandNumber: number, lastPlayedAt: string }} PlayerTableInput
 * @typedef {{ playerId: Id, tournamentId: Id, lastTableId: Id, lastHandNumber: number, lastPlayedAt: string }} PlayerTournamentInput
 * @typedef {z.output<typeof PlayerTableRow>} PlayerTableLink
 * @typedef {z.output<typeof PlayerTournamentRow>} PlayerTournamentLink
 * @typedef {z.output<typeof TournamentTableRow>} TournamentTableLink
 */

const absentAsUndefined = z
  .string()
  .nullable()
  .transform((value) => value ?? undefined);

const userColumns = {
  id: z.string(),
  name: absentAsUndefined,
  email: absentAsUndefined,
  settings: z
    .string()
    .transform((json) => JSON.parse(json))
    .pipe(UserSettings),
};

const UserRow = z.object(userColumns);

const UserProfileRow = z
  .object({ ...userColumns, created_at: z.string(), updated_at: z.string() })
  .transform(({ created_at, updated_at, ...user }) => ({
    ...user,
    createdAt: created_at,
    updatedAt: updated_at,
  }));

const PlayerTableRow = z
  .object({
    table_id: z.string(),
    tournament_id: z.string().nullable(),
    last_hand_number: z.int(),
    last_played_at: z.string(),
  })
  .transform((row) => ({
    tableId: row.table_id,
    ...(row.tournament_id ? { tournamentId: row.tournament_id } : {}),
    lastHandNumber: row.last_hand_number,
    lastPlayedAt: row.last_played_at,
  }));

const PlayerTournamentRow = z
  .object({
    tournament_id: z.string(),
    last_table_id: z.string(),
    last_hand_number: z.int(),
    last_played_at: z.string(),
  })
  .transform((row) => ({
    tournamentId: row.tournament_id,
    lastTableId: row.last_table_id,
    lastHandNumber: row.last_hand_number,
    lastPlayedAt: row.last_played_at,
  }));

const TournamentTableRow = z
  .object({
    table_id: z.string(),
    last_hand_number: z.int(),
    last_played_at: z.string(),
  })
  .transform((row) => ({
    tableId: row.table_id,
    lastHandNumber: row.last_hand_number,
    lastPlayedAt: row.last_played_at,
  }));

/**
 * @template {z.ZodType} Schema
 * @param {Schema} schema
 * @param {unknown} row - a row as SQLite returned it, if any
 * @returns {z.output<Schema> | undefined}
 */
function parseRow(schema, row) {
  return row === undefined ? undefined : schema.parse(row);
}

/** @type {DatabaseSync|undefined} */
let db;

/** @returns {DatabaseSync} */
function getDatabase() {
  if (!db) throw new Error("Store not initialized");
  return db;
}

/**
 * @param {string} [dbPath] - Optional path for database. Use ":memory:" for in-memory DB.
 */
export function initialize(dbPath = undefined) {
  if (db) return;
  const isInMemory = dbPath === ":memory:";
  try {
    dbPath = openDatabase(isInMemory, dbPath);
    migrateStore(getDatabase());
  } catch (error) {
    close();
    throw error;
  }

  logger.info("store initialized", { path: dbPath });
}

/** @param {SaveUserInput} user */
export function saveUser(user) {
  const db = getDatabase();

  const settingsJson = JSON.stringify(user.settings);
  const nameForDb = user.name ?? null;
  const emailForDb = user.email ?? null;
  const stmt = db.prepare(`
    INSERT INTO users (id, name, email, settings, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      email = excluded.email,
      settings = excluded.settings,
      updated_at = datetime('now')
  `);
  stmt.run(user.id, nameForDb, emailForDb, settingsJson);
}

/**
 * @param {string} id
 * @returns {User|void}
 */
export function loadUser(id) {
  const user = loadUserProfile(id);
  if (!user) return;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    settings: user.settings,
  };
}

/**
 * @param {string} email
 * @returns {User|void}
 */
export function loadUserByEmail(email) {
  const db = getDatabase();

  const stmt = db.prepare(
    "SELECT id, name, email, settings, created_at, updated_at FROM users WHERE email = ? ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT 1",
  );
  return parseRow(UserRow, stmt.get(email));
}

/**
 * @param {string} id
 * @returns {UserProfile|void}
 */
export function loadUserProfile(id) {
  const db = getDatabase();
  if (!id) return;

  const stmt = db.prepare(
    "SELECT id, name, email, settings, created_at, updated_at FROM users WHERE id = ?",
  );
  return parseRow(UserProfileRow, stmt.get(id));
}

const KEEP_LATEST_TABLE_ACTIVITY = `
      ON CONFLICT(player_id, table_id) DO UPDATE SET
        tournament_id = excluded.tournament_id,
        last_hand_number = MAX(player_tables.last_hand_number, excluded.last_hand_number),
        last_played_at = CASE
          WHEN player_tables.last_played_at >= excluded.last_played_at
          THEN player_tables.last_played_at
          ELSE excluded.last_played_at
        END
`;

const KEEP_LATEST_TOURNAMENT_ACTIVITY = `
      ON CONFLICT(player_id, tournament_id) DO UPDATE SET
        last_table_id = CASE
          WHEN player_tournaments.last_played_at >= excluded.last_played_at
          THEN player_tournaments.last_table_id
          ELSE excluded.last_table_id
        END,
        last_hand_number = CASE
          WHEN player_tournaments.last_played_at >= excluded.last_played_at
          THEN player_tournaments.last_hand_number
          ELSE excluded.last_hand_number
        END,
        last_played_at = CASE
          WHEN player_tournaments.last_played_at >= excluded.last_played_at
          THEN player_tournaments.last_played_at
          ELSE excluded.last_played_at
        END
`;

/**
 * @param {PlayerTableInput[]} entries
 */
export function recordPlayerTableActivity(entries) {
  const db = getDatabase();
  runInTransaction(db, () => {
    const stmt = db.prepare(`
      INSERT INTO player_tables (
        player_id, table_id, tournament_id, last_hand_number, last_played_at
      )
      VALUES (?, ?, ?, ?, ?)
      ${KEEP_LATEST_TABLE_ACTIVITY}
    `);
    for (const entry of entries) {
      stmt.run(
        entry.playerId,
        entry.tableId,
        entry.tournamentId ?? null,
        entry.lastHandNumber,
        entry.lastPlayedAt,
      );
    }
  });
}

/**
 * @param {PlayerTournamentInput[]} entries
 */
export function recordPlayerTournamentActivity(entries) {
  const db = getDatabase();
  runInTransaction(db, () => {
    const stmt = db.prepare(`
      INSERT INTO player_tournaments (
        player_id, tournament_id, last_table_id, last_hand_number, last_played_at
      )
      VALUES (?, ?, ?, ?, ?)
      ${KEEP_LATEST_TOURNAMENT_ACTIVITY}
    `);
    for (const entry of entries) {
      stmt.run(
        entry.playerId,
        entry.tournamentId,
        entry.lastTableId,
        entry.lastHandNumber,
        entry.lastPlayedAt,
      );
    }
  });
}

/**
 * @param {PlayerTableInput[]} tableEntries
 * @param {PlayerTournamentInput[]} [tournamentEntries]
 */
export function recordHandActivity(tableEntries, tournamentEntries = []) {
  const db = getDatabase();
  runInTransaction(db, () => {
    recordPlayerTableActivity(tableEntries);
    recordPlayerTournamentActivity(tournamentEntries);
  });
}

/**
 * @param {Id} playerId
 * @returns {PlayerTableLink[]}
 */
export function listPlayerTables(playerId) {
  const db = getDatabase();

  const stmt = db.prepare(`
    SELECT table_id, tournament_id, last_hand_number, last_played_at
    FROM player_tables
    WHERE player_id = ?
    ORDER BY last_played_at DESC, table_id DESC
  `);

  return z.array(PlayerTableRow).parse(stmt.all(playerId));
}

/**
 * @param {Id} playerId
 * @returns {PlayerTournamentLink[]}
 */
export function listPlayerTournaments(playerId) {
  const db = getDatabase();

  const stmt = db.prepare(`
    SELECT tournament_id, last_table_id, last_hand_number, last_played_at
    FROM player_tournaments
    WHERE player_id = ?
    ORDER BY last_played_at DESC, tournament_id DESC
  `);

  return z.array(PlayerTournamentRow).parse(stmt.all(playerId));
}

/**
 * @param {Id} playerId
 * @param {Id} tournamentId
 * @returns {PlayerTableLink[]}
 */
export function listPlayerTablesForTournament(playerId, tournamentId) {
  const db = getDatabase();

  const stmt = db.prepare(`
    SELECT table_id, tournament_id, last_hand_number, last_played_at
    FROM player_tables
    WHERE player_id = ? AND tournament_id = ?
    ORDER BY last_played_at DESC, table_id DESC
  `);

  return z.array(PlayerTableRow).parse(stmt.all(playerId, tournamentId));
}

/**
 * @param {Id} tournamentId
 * @returns {TournamentTableLink[]}
 */
export function listTournamentTables(tournamentId) {
  const db = getDatabase();

  const stmt = db.prepare(`
    SELECT
      table_id,
      MAX(last_hand_number) AS last_hand_number,
      MAX(last_played_at) AS last_played_at
    FROM player_tables
    WHERE tournament_id = ?
    GROUP BY table_id
    ORDER BY last_played_at DESC, table_id DESC
  `);

  return z.array(TournamentTableRow).parse(stmt.all(tournamentId));
}

const KEEP_FIRST_COMPLETION = `
      ON CONFLICT(player_id, chapter) DO UPDATE SET
        completed_at = MIN(learn_progress.completed_at, excluded.completed_at)
`;

/**
 * Marks a chapter finished, keeping the first time it was.
 * @param {Id} playerId
 * @param {string} chapter
 * @param {string} completedAt
 */
export function recordChapterFinished(playerId, chapter, completedAt) {
  getDatabase()
    .prepare(
      `INSERT INTO learn_progress (player_id, chapter, completed_at)
      VALUES (?, ?, ?)
      ${KEEP_FIRST_COMPLETION}`,
    )
    .run(playerId, chapter, completedAt);
}

/**
 * @param {Id} playerId
 * @returns {string[]} The slugs of the chapters the player finished
 */
export function listFinishedChapters(playerId) {
  const rows = getDatabase()
    .prepare("SELECT chapter FROM learn_progress WHERE player_id = ?")
    .all(playerId);
  return z
    .array(z.object({ chapter: z.string() }))
    .parse(rows)
    .map(({ chapter }) => chapter);
}

/**
 * Reassigns indexed game participation and learn progress from one player
 * id to another.
 * @param {Id} fromPlayerId
 * @param {Id} toPlayerId
 */
export function migratePlayerData(fromPlayerId, toPlayerId) {
  const db = getDatabase();
  if (fromPlayerId === toPlayerId) {
    throw new Error("Cannot migrate player data to the same player id");
  }

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO player_tables (
        player_id, table_id, tournament_id, last_hand_number, last_played_at
      )
      SELECT ?, table_id, tournament_id, last_hand_number, last_played_at
      FROM player_tables WHERE player_id = ?
      ${KEEP_LATEST_TABLE_ACTIVITY}`,
    ).run(toPlayerId, fromPlayerId);
    db.prepare(
      `INSERT INTO player_tournaments (
        player_id, tournament_id, last_table_id, last_hand_number, last_played_at
      )
      SELECT ?, tournament_id, last_table_id, last_hand_number, last_played_at
      FROM player_tournaments WHERE player_id = ?
      ${KEEP_LATEST_TOURNAMENT_ACTIVITY}`,
    ).run(toPlayerId, fromPlayerId);
    db.prepare(
      `INSERT INTO learn_progress (player_id, chapter, completed_at)
      SELECT ?, chapter, completed_at FROM learn_progress WHERE player_id = ?
      ${KEEP_FIRST_COMPLETION}`,
    ).run(toPlayerId, fromPlayerId);
    db.prepare("DELETE FROM player_tables WHERE player_id = ?").run(
      fromPlayerId,
    );
    db.prepare("DELETE FROM player_tournaments WHERE player_id = ?").run(
      fromPlayerId,
    );
    db.prepare("DELETE FROM learn_progress WHERE player_id = ?").run(
      fromPlayerId,
    );
  });
}

/**
 * @param {Id} id
 */
export function deleteUser(id) {
  const db = getDatabase();

  const stmt = db.prepare("DELETE FROM users WHERE id = ?");
  stmt.run(id);
}

/**
 * Deletes anonymous users created before a cutoff when they have neither
 * recorded play nor a finished chapter.
 * @param {string} cutoff
 * @returns {Id[]}
 */
export function deleteOrphanGuestUsersCreatedBefore(cutoff) {
  const db = getDatabase();

  const rows = db
    .prepare(
      `
      DELETE FROM users
      WHERE users.email IS NULL
        AND datetime(users.created_at) < datetime(?)
        AND NOT EXISTS (
          SELECT 1 FROM player_tables
          WHERE player_tables.player_id = users.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM player_tournaments
          WHERE player_tournaments.player_id = users.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM learn_progress
          WHERE learn_progress.player_id = users.id
        )
      RETURNING id
    `,
    )
    .all(cutoff);

  return z
    .array(z.object({ id: z.string() }))
    .parse(rows)
    .map(({ id }) => id);
}

export function close() {
  if (db) {
    db.close();
    db = undefined;
    logger.info("store closed");
  }
}

/** @returns {number} */
export function count() {
  const db = getDatabase();

  const stmt = db.prepare("SELECT COUNT(*) as count FROM users");
  return z.object({ count: z.int() }).parse(stmt.get()).count;
}

// For testing - allows resetting state
export function _reset() {
  if (db) {
    db.close();
    db = undefined;
  }
}

/**
 * @param {boolean} isInMemory
 * @param {string} [dbPath]
 * @returns {string|undefined}
 */
function openDatabase(isInMemory, dbPath) {
  if (isInMemory) {
    db = new DatabaseSync(":memory:");
    return dbPath;
  }

  const dataDir = getDataDir();
  mkdirSync(dataDir, { recursive: true });

  const resolvedPath = `${dataDir}/poker.db`;
  db = new DatabaseSync(resolvedPath);
  db.exec("PRAGMA journal_mode=WAL");
  return resolvedPath;
}
