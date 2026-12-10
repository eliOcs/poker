import { existsSync, readFileSync, rmSync } from "node:fs";
import * as z from "zod";
import { getDataDir } from "./poker/hand-history/io.js";
import {
  parseFileValue,
  UtcTimestamp,
} from "./poker/hand-history/ohh-values.js";
import {
  Blinds,
  BreakPhase,
  cents,
  count,
  replaceSave,
  tickCount,
} from "./poker/saved-game.js";
import { minutes, ticks } from "../shared/duration.js";
import * as Tournament from "../shared/tournament.js";
import * as Store from "./store.js";
import { showEntrantAs } from "./mtt-registration.js";
import * as logger from "./logger.js";

/**
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 */

/** Raise it when a saved tournament no longer fits the code that loads it. */
const SAVED_TOURNAMENT_VERSION = 1;

const SavedEntrant = z.object({
  playerId: z.string().min(1),
  name: z.string().optional(),
  avatarRevision: z.string().optional(),
  state: z.object({ status: z.literal("registered") }),
  stack: cents,
  handsPlayed: count,
  rebuysUsed: count,
  registrationOrder: count,
});

/**
 * A tournament as its save holds it: still in registration, so without
 * tables or a clock.
 * @type {z.ZodType<ManagedTournament>}
 */
const SavedTournament = z.object({
  id: z.string().min(1),
  name: z.string(),
  status: z.literal("registration"),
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
  entrants: z
    .array(SavedEntrant)
    .transform(
      (entrants) =>
        new Map(entrants.map((entrant) => [entrant.playerId, entrant])),
    ),
  tables: z.tuple([]),
  nextRegistrationOrder: count,
});

/** @param {string} tournamentId */
function savedTournamentPath(tournamentId) {
  return `${getDataDir()}/${tournamentId}.mtt.json`;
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
 * Saves a tournament in registration, which lives only in memory otherwise.
 * @param {ManagedTournament} tournament
 */
export function saveTournament(tournament) {
  changeSave(tournament.id, (filePath) => {
    replaceSave(
      filePath,
      JSON.stringify({
        version: SAVED_TOURNAMENT_VERSION,
        tournament: {
          ...tournament,
          entrants: [...tournament.entrants.values()],
        },
      }),
    );
  });
}

/**
 * A started tournament no longer fits its save.
 * @param {string} tournamentId
 */
export function deleteSavedTournament(tournamentId) {
  changeSave(tournamentId, (filePath) => {
    rmSync(filePath, { force: true });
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
 * @param {string} tournamentId
 * @returns {ManagedTournament | undefined}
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
  return parseFileValue(
    SavedTournament,
    saved.tournament,
    `saved tournament ${tournamentId}`,
  );
}

/**
 * The tournament as it was last saved, with its players as they are now.
 * A save it refuses is logged, and the tournament stays closed.
 * @param {string} tournamentId
 * @returns {ManagedTournament | undefined}
 */
export function loadSavedTournament(tournamentId) {
  try {
    const tournament = readSavedTournament(tournamentId);
    if (!tournament) return;
    showPlayersAsTheyAre(tournament);
    return tournament;
  } catch (err) {
    logger.error("saved tournament refused", {
      tournament: { id: tournamentId },
      error: { message: /** @type {Error} */ (err).message },
    });
    return undefined;
  }
}
