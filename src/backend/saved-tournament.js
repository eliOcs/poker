import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import * as z from "zod";
import { getDataDir } from "./poker/hand-history/io.js";
import {
  parseFileValue,
  UtcTimestamp,
} from "./poker/hand-history/ohh-values.js";
import {
  Blinds,
  BreakPhase,
  blindScheduleReachesLevel,
  blindScheduleRefusal,
  cents,
  count,
  isBetweenHands,
  parseSavedTable,
  replaceSave,
  snapshotTable,
  tickCount,
} from "./poker/saved-game.js";
import { seatIndex } from "./poker/seat-index.js";
import { minutes, ticks } from "../shared/duration.js";
import * as Tournament from "../shared/tournament.js";
import * as Store from "./store.js";
import { getEntrantSeat, showEntrantAtSeat } from "./mtt-seating.js";
import { showEntrantAs } from "./mtt-registration.js";
import * as logger from "./logger.js";

/**
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {{ tournament: ManagedTournament, games: Game[] }} SavedTournament
 */

/** Raise it when a saved tournament no longer fits the code that loads it. */
const SAVED_TOURNAMENT_VERSION = 1;

const SUFFIX = ".mtt.json";

/** How long a save nobody changed or watched outlasts its tournament. */
const ABANDONED_SAVE_MS = 30 * 24 * 60 * 60 * 1000;

const RegisteredState = z.object({ status: z.literal("registered") });

/** A finished tournament is not saved: its summary holds it. */
const EntrantState = z.discriminatedUnion("status", [
  RegisteredState,
  z.object({
    status: z.literal("seated"),
    tableId: z.string().min(1),
    seatIndex: z.int().min(0).transform(seatIndex),
  }),
  z.object({
    status: z.literal("eliminated"),
    finishPosition: z.int().min(1),
  }),
]);

/** @param {z.ZodType<import('./mtt.js').EntrantState>} state */
const entrants = (state) =>
  z
    .array(
      z.object({
        playerId: z.string().min(1),
        name: z.string().optional(),
        avatarRevision: z.string().optional(),
        state,
        stack: cents,
        handsPlayed: count,
        rebuysUsed: count,
        registrationOrder: count,
      }),
    )
    .transform(
      (list) => new Map(list.map((entrant) => [entrant.playerId, entrant])),
    );

const SavedManagedTable = z.object({
  tableId: z.string().min(1),
  tableName: z.string(),
  createdOrder: count,
  createdAt: UtcTimestamp,
  closedAt: UtcTimestamp.optional(),
});

const tournamentFields = {
  id: z.string().min(1),
  name: z.string(),
  ownerId: z.string().min(1),
  ownerName: z.string().optional(),
  buyIn: cents,
  tableSize: z.int().min(2),
  initialStack: cents,
  speed: z.literal(
    Tournament.TOURNAMENT_SPEED_PRESETS.map(({ value }) => value),
  ),
  maxRebuys: count,
  entryPeriodLevels: count,
  entryPeriodOpen: z.boolean(),
  level: z.int().min(1),
  levelTicks: tickCount,
  breakPhase: BreakPhase,
  pendingRebalance: z.boolean(),
  blindLevels: z.array(Blinds.extend({ level: z.int().min(1) })).min(1),
  levelDurationTicks: z.int().positive().transform(ticks),
  breakAfterLevels: z.array(z.int().min(1)),
  breakDurationTicks: tickCount,
  durationMinutes: z.number().positive().transform(minutes),
  createdAt: UtcTimestamp,
  nextRegistrationOrder: count,
};

/**
 * A tournament as its save holds it: in registration, with only registered
 * players and no tables yet, or running.
 * @type {z.ZodType<ManagedTournament>}
 */
const SavedManagedTournament = z
  .discriminatedUnion("status", [
    z.object({
      ...tournamentFields,
      status: z.literal("registration"),
      entrants: entrants(RegisteredState),
      tables: z.tuple([]),
    }),
    z.object({
      ...tournamentFields,
      status: z.literal("running"),
      startedAt: UtcTimestamp,
      entrants: entrants(EntrantState),
      tables: z.array(SavedManagedTable).min(1),
    }),
  ])
  .refine(blindScheduleReachesLevel, blindScheduleRefusal);

/**
 * Each table of a running tournament as it last stood between hands. A
 * table in the middle of a hand keeps the snapshot from before it, so a
 * restart loses that hand, as it does at any other table.
 * @type {Map<string, Game>}
 */
const tableSnapshots = new Map();

/** @param {string} tournamentId */
function savedTournamentPath(tournamentId) {
  return `${getDataDir()}/${tournamentId}${SUFFIX}`;
}

/**
 * A tournament whose save cannot change still runs; the failure is logged.
 * @param {string} tournamentId
 * @param {(filePath: string) => void} change
 */
function changeSave(tournamentId, change) {
  try {
    change(savedTournamentPath(tournamentId));
  } catch (err) {
    logger.error("tournament save failed", {
      err,
      tournament: { id: tournamentId },
    });
  }
}

/**
 * Takes a snapshot of each of a running tournament's tables that is between
 * hands. A table changes only while it is between hands, and a tournament
 * that changes it then remembers it before it deals again.
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 */
export function rememberTables(tournament, games) {
  if (tournament.status !== "running") return;
  for (const { tableId } of tournament.tables) {
    const game = /** @type {Game} */ (games.get(tableId));
    if (isBetweenHands(game)) tableSnapshots.set(tableId, snapshotTable(game));
  }
}

/**
 * Saves a tournament in registration or running with its tables, which
 * live only in memory otherwise. A finished one loses its save: its summary
 * holds it.
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 */
export function saveTournament(tournament, games) {
  if (tournament.status === "finished") {
    for (const { tableId } of tournament.tables) tableSnapshots.delete(tableId);
    changeSave(tournament.id, (filePath) => {
      rmSync(filePath, { force: true });
    });
    return;
  }
  changeSave(tournament.id, (filePath) => {
    rememberTables(tournament, games);
    const snapshot = JSON.stringify(
      {
        version: SAVED_TOURNAMENT_VERSION,
        tournament: {
          ...tournament,
          entrants: [...tournament.entrants.values()],
        },
        games: tournament.tables.map(({ tableId }) =>
          tableSnapshots.get(tableId),
        ),
      },
      (key, value) => (key === "tickTimer" ? undefined : value),
    );
    replaceSave(filePath, snapshot);
  });
}

/**
 * Players may have renamed themselves or changed avatars since the save.
 * @param {ManagedTournament} tournament
 */
function showPlayersAsTheyAre(tournament) {
  tournament.ownerName =
    Store.loadUser(tournament.ownerId)?.name ?? tournament.ownerName;
  for (const entrant of tournament.entrants.values()) {
    const user = Store.loadUser(entrant.playerId);
    if (user) showEntrantAs(entrant, user);
  }
}

/**
 * Seats its seated players where the tournament says they sit, under the
 * names and avatars they have now.
 * @param {SavedTournament} saved
 */
function seatPlayers({ tournament, games }) {
  const gameById = new Map(games.map((game) => [game.id, game]));
  for (const entrant of tournament.entrants.values()) {
    const entrantSeat = getEntrantSeat(entrant.state);
    if (!entrantSeat) continue;
    const seat = gameById.get(entrantSeat.tableId)?.seats[
      entrantSeat.seatIndex
    ];
    if (seat?.empty !== false || seat.player.id !== entrant.playerId) {
      throw new Error(`${entrant.playerId} is not at their saved seat`);
    }
    showEntrantAtSeat(seat, entrant);
  }
}

/**
 * @param {string} tournamentId
 * @returns {SavedTournament | undefined}
 */
function readSavedTournament(tournamentId) {
  const filePath = savedTournamentPath(tournamentId);
  if (!existsSync(filePath)) return;
  const saved = JSON.parse(readFileSync(filePath, "utf8"));
  if (
    saved?.version !== SAVED_TOURNAMENT_VERSION ||
    saved.tournament?.id !== tournamentId
  ) {
    throw new Error(
      `saved tournament ${tournamentId} does not fit this version`,
    );
  }
  const label = `saved tournament ${tournamentId}`;
  const tournament = parseFileValue(
    SavedManagedTournament,
    saved.tournament,
    label,
  );
  // Saves of tournaments in registration were first written without tables.
  const games = z
    .array(z.unknown())
    .default([])
    .parse(saved.games)
    .map((game) => parseSavedTable(game, label));
  if (
    games.map(({ id }) => id).join() !==
      tournament.tables.map(({ tableId }) => tableId).join() ||
    games.some(
      (game) => game.kind !== "mtt" || game.tournamentId !== tournamentId,
    )
  ) {
    throw new Error(`${label} does not hold its tables`);
  }
  return { tournament, games };
}

/**
 * The tournament as it was last saved, with its tables, and its players as
 * they are now. A save it refuses is logged, and the tournament stays closed.
 * @param {string} tournamentId
 * @returns {SavedTournament | undefined}
 */
export function loadSavedTournament(tournamentId) {
  try {
    const saved = readSavedTournament(tournamentId);
    if (!saved) return;
    showPlayersAsTheyAre(saved.tournament);
    seatPlayers(saved);
    return saved;
  } catch (err) {
    logger.error("saved tournament refused", {
      tournament: { id: tournamentId },
      error: { message: /** @type {Error} */ (err).message },
    });
    return undefined;
  }
}

/** The ids of the tournaments saved in the data directory. */
export function listSavedTournamentIds() {
  return readdirSync(getDataDir())
    .filter((name) => name.endsWith(SUFFIX))
    .map((name) => name.slice(0, -SUFFIX.length));
}

/**
 * Deletes the saves of the tournaments not in memory that nobody changed or
 * watched for 30 days. A running tournament is always in memory, and one in
 * registration is saved as it leaves memory, so these are tournaments in
 * registration that nobody came back to.
 * @param {(tournamentId: string) => boolean} isInMemory
 * @param {number} now
 */
export function deleteAbandonedSaves(isInMemory, now) {
  for (const tournamentId of listSavedTournamentIds()) {
    if (isInMemory(tournamentId)) continue;
    changeSave(tournamentId, (filePath) => {
      if (now - statSync(filePath).mtimeMs < ABANDONED_SAVE_MS) return;
      rmSync(filePath);
      logger.info("abandoned tournament save deleted", {
        tournament: { id: tournamentId },
      });
    });
  }
}
