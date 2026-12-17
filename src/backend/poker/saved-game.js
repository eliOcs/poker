import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { getDataDir } from "./hand-history/io.js";
import * as z from "zod";
import { Card } from "./deck.js";
import { seatIndex } from "./seat-index.js";
import { parseFileValue, UtcTimestamp } from "./hand-history/ohh-values.js";
import * as Tournament from "../../shared/tournament.js";
import { minutes, ticks } from "../../shared/duration.js";
import * as Actions from "./actions.js";
import { clearTable } from "./game-hand-lifecycle.js";
import * as Seat from "./seat.js";
import { deleteAbandonedSaves } from "../abandoned-saves.js";
import * as logger from "../logger.js";

/**
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('../id.js').Id} Id
 */

/** Raise it when a saved game no longer fits the code that loads it. */
export const SAVED_GAME_VERSION = 1;

/** Timers and the open hand log belong to the process that made them. */
const PROCESS_KEYS = new Set(["tickTimer", "turnTimer", "handLog"]);

export const cents = z.int().min(0);
export const count = z.int().min(0);
export const tickCount = count.transform(ticks);
const SeatIndex = z.int().min(0).transform(seatIndex);

/**
 * A field the game always has but may leave undefined, which JSON leaves out.
 * @template {z.ZodType} T
 * @param {T} schema
 */
const unset = (schema) => schema.optional().transform((value) => value);

/** Pending sit-outs take effect as a hand ends, before any save. */
const Presence = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("playing") }),
  z.object({ kind: z.literal("sitting-out"), missedBigBlind: z.boolean() }),
]);

/**
 * @param {boolean | undefined} sittingOut
 * @param {boolean} missedBigBlind
 * @returns {import('./seat.js').Presence}
 */
function presenceSavedAsFlags(sittingOut, missedBigBlind) {
  return sittingOut
    ? { kind: "sitting-out", missedBigBlind }
    : { kind: "playing" };
}

const SavedPlayer = z.object({
  id: z.string().min(1),
  name: unset(z.string()),
  avatarRevision: z.string().optional(),
  bot: z.literal(true).optional(),
});

const SavedSeat = z.discriminatedUnion("empty", [
  z.object({ empty: z.literal(true) }),
  z
    .object({
      empty: z.literal(false),
      player: SavedPlayer,
      stack: cents,
      bet: cents,
      totalInvested: cents,
      totalBuyIn: cents,
      handsPlayed: count,
      cards: z.array(Card),
      betting: z.literal("open").default("open"),
      presence: Presence.optional(),
      sittingOut: z.boolean().optional(),
      missedBigBlind: z.boolean().default(false),
      disconnected: z.boolean(),
      disclosure: z
        .object({ kind: z.literal("hidden") })
        .default({ kind: "hidden" }),
      bustedPosition: z.int().min(1).optional(),
    })
    .transform(({ sittingOut, missedBigBlind, presence, ...seat }) => ({
      ...seat,
      presence: presence ?? presenceSavedAsFlags(sittingOut, missedBigBlind),
    })),
]);

export const BreakPhase = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal(["none", "pending"]) }),
  z.object({ kind: z.literal("on"), elapsedTicks: tickCount }),
]);

/**
 * @param {{ onBreak: boolean, pendingBreak: boolean, breakTicks: import('../../shared/duration.js').Ticks }} flags
 * @returns {import('./tournament-clock.js').BreakPhase}
 */
function breakPhaseSavedAsFlags({ onBreak, pendingBreak, breakTicks }) {
  if (onBreak) return { kind: "on", elapsedTicks: breakTicks };
  return { kind: pendingBreak ? "pending" : "none" };
}

export const Blinds = z.object({ ante: cents, small: cents, big: cents });

/** What a tournament's table holds of its tournament's schedule and clock. */
const tournamentFields = {
  competitionId: z.string().min(1),
  name: z.string(),
  level: z.int().min(1),
  levelTicks: tickCount,
  startTime: unset(UtcTimestamp),
  initialStack: cents,
  winner: unset(SeatIndex),
  buyIn: cents,
  blindLevels: z.array(Blinds.extend({ level: z.int().min(1) })).min(1),
  levelDurationTicks: z.int().positive().transform(ticks),
  breakAfterLevels: z.array(z.int().min(1)),
  breakDurationTicks: tickCount,
  durationMinutes: z.number().positive().transform(minutes),
  speed: z.literal(
    Tournament.TOURNAMENT_SPEED_PRESETS.map(({ value }) => value),
  ),
};

/**
 * @param {{ blindLevels: { level: number }[], level: number }} tournament
 */
export function blindScheduleReachesLevel({ blindLevels, level }) {
  return (
    blindLevels.every((blinds, i) => blinds.level === i + 1) &&
    level <= blindLevels.length
  );
}

export const blindScheduleRefusal = {
  message: "the blind schedule does not count up to the current level",
  path: ["level"],
};

const SitAndGoState = z
  .object({
    ...tournamentFields,
    kind: z.literal("sitngo"),
    breakPhase: BreakPhase.optional(),
    onBreak: z.boolean().default(false),
    pendingBreak: z.boolean().default(false),
    breakTicks: tickCount.default(ticks(0)),
  })
  .refine(blindScheduleReachesLevel, blindScheduleRefusal)
  .transform(
    ({ breakPhase, onBreak, pendingBreak, breakTicks, ...tournament }) => ({
      ...tournament,
      breakPhase:
        breakPhase ??
        breakPhaseSavedAsFlags({ onBreak, pendingBreak, breakTicks }),
    }),
  );

const MttState = z
  .object({
    ...tournamentFields,
    kind: z.literal("mtt"),
    breakPhase: BreakPhase,
    lastRebuyLevel: unset(z.int().min(1)),
  })
  .refine(blindScheduleReachesLevel, blindScheduleRefusal);

const ActionClock = z.object({
  waitTicks: tickCount,
  countdownTicks: tickCount,
});

/** Busted MTT players still choosing whether to re-enter. */
const RebuyDecision = z.object({
  entries: z.array(
    z.object({
      playerId: z.string().min(1),
      seatIndex: SeatIndex,
      resolution: z.literal(["rebuy", "leave"]).optional(),
    }),
  ),
  clock: ActionClock,
});

const speakerFields = {
  id: z.int().positive(),
  seat: SeatIndex,
  name: unset(z.string()),
};

const ActionEntry = z.discriminatedUnion("action", [
  z.object({
    ...speakerFields,
    kind: z.literal("action"),
    action: z.enum(["fold", "check"]),
  }),
  z.object({
    ...speakerFields,
    kind: z.literal("action"),
    action: z.enum(["call", "bet", "raise"]),
    amount: cents,
    allIn: z.boolean(),
  }),
]);

const TableLogEntry = z.discriminatedUnion("kind", [
  z.object({ ...speakerFields, kind: z.literal("chat"), message: z.string() }),
  z.object({ ...speakerFields, kind: z.literal("emote"), emoji: z.string() }),
  z.object({ ...speakerFields, kind: z.literal("voice") }),
  ActionEntry,
  z.object({
    id: z.int().positive(),
    kind: z.literal("hand"),
    handNumber: count,
  }),
  z.object({
    id: z.int().positive(),
    kind: z.literal("board"),
    street: z.enum(["flop", "turn", "river"]),
    cards: z.array(Card),
  }),
  z.discriminatedUnion("change", [
    z.object({
      ...speakerFields,
      kind: z.literal("seat"),
      change: z.enum(["join", "leave", "sitOut", "sitIn"]),
    }),
    z.object({
      ...speakerFields,
      kind: z.literal("seat"),
      change: z.literal("buyIn"),
      amount: cents,
    }),
  ]),
  z.object({
    id: z.int().positive(),
    kind: z.literal("blinds"),
    level: count,
    small: cents,
    big: cents,
    ante: cents,
  }),
  z.object({ ...speakerFields, kind: z.literal("place"), place: count }),
  z.object({ ...speakerFields, kind: z.literal("show"), cards: z.array(Card) }),
  z.object({
    ...speakerFields,
    kind: z.literal("move"),
    tableName: z.string(),
  }),
  z.object({
    ...speakerFields,
    kind: z.literal("win"),
    amount: cents,
    hand: unset(z.string()),
    pot: unset(z.object({ index: count, count: count.min(2) })),
  }),
]);

const gameFields = {
  id: z.string().min(1),
  running: z.boolean(),
  button: SeatIndex,
  blinds: Blinds,
  tableName: unset(z.string()),
  seats: z.array(SavedSeat).min(2),
  deck: z.array(Card),
  randomState: z.number().optional(),
  board: z.object({ cards: z.array(Card) }),
  hand: z.object({
    phase: z.literal("waiting"),
    collectedPot: cents,
    currentBet: cents,
    lastRaiseSize: cents,
  }),
  handNumber: count,
  actionClock: ActionClock,
  tableLog: z.array(TableLogEntry).default([]),
};

/**
 * A table as its save holds it: between hands, so without the state of a
 * hand being played.
 * @type {z.ZodType<Game>}
 */
const SavedGame = z
  .discriminatedUnion("kind", [
    z.object({ ...gameFields, kind: z.literal(["cash", "bots"]) }),
    z.object({
      ...gameFields,
      kind: z.literal("sitngo"),
      tournament: SitAndGoState,
    }),
    z.object({
      ...gameFields,
      kind: z.literal("mtt"),
      tournamentId: z.string().min(1),
      tournament: MttState,
      pendingRebuyDecision: RebuyDecision.optional(),
    }),
  ])
  .refine(({ button, seats }) => button < seats.length, {
    message: "the button is not at the table",
    path: ["button"],
  });

const SUFFIX = ".game.json";

/** @param {Id} gameId */
function savedGamePath(gameId) {
  return `${getDataDir()}/${gameId}${SUFFIX}`;
}

/**
 * Deletes the saves of the tables not in memory that nobody played at or
 * opened for 30 days. Their hand histories still hold every hand.
 * @param {(gameId: string) => boolean} isInMemory
 * @param {number} now
 */
export function deleteAbandonedGameSaves(isInMemory, now) {
  deleteAbandonedSaves(SUFFIX, isInMemory, now);
}

/**
 * Whether the game can be saved as it is: no hand is being played or still
 * waits to be recorded.
 * @param {Game} game
 */
export function isBetweenHands(game) {
  return game.hand.phase === "waiting" && game.pendingHandHistory === undefined;
}

/**
 * The game as its save holds it: without what belongs to this process, a
 * hand counting down, or the finished hand, which its history keeps.
 * @param {Game} game
 * @returns {Game}
 */
export function snapshotTable(game) {
  const copy = /** @type {Game} */ (
    JSON.parse(
      JSON.stringify(game, (key, value) =>
        PROCESS_KEYS.has(key) ? undefined : value,
      ),
    )
  );
  delete copy.countdown;
  // Nor is the start of the hand an MTT deals as the one before ends.
  delete copy.startingNextHand;
  clearTable(copy);
  copy.deck = [];
  for (const seat of copy.seats) {
    if (!seat.empty) Seat.resetForNewHand(seat);
  }
  return copy;
}

/**
 * Replaces a save with a snapshot. The previous save goes first: should the
 * write fail, what it saved is lost, and logged as missing when it is next
 * asked for, rather than restored as it was some time before.
 * @param {string} filePath
 * @param {string} snapshot
 */
export function replaceSave(filePath, snapshot) {
  rmSync(filePath, { force: true });
  mkdirSync(getDataDir(), { recursive: true });
  writeFileSync(`${filePath}.tmp`, snapshot, "utf8");
  renameSync(`${filePath}.tmp`, filePath);
}

/**
 * An MTT table is saved with its tournament instead.
 * @param {Game} game
 */
export function saveGame(game) {
  if (game.kind === "mtt") return;
  replaceSave(
    savedGamePath(game.id),
    JSON.stringify({ version: SAVED_GAME_VERSION, game: snapshotTable(game) }),
  );
}

/**
 * The game as it was saved after its last hand.
 * @param {Id} gameId
 * @returns {Game | undefined}
 */
export function readSavedGame(gameId) {
  const filePath = savedGamePath(gameId);
  if (!existsSync(filePath)) return;
  const saved = JSON.parse(readFileSync(filePath, "utf8"));
  if (saved?.version !== SAVED_GAME_VERSION || saved.game?.id !== gameId) {
    throw new Error(`saved game ${gameId} does not fit this version`);
  }
  return parseFileValue(SavedGame, saved.game, `saved game ${gameId}`);
}

/**
 * The game as it was last saved, with nobody connected to it yet. A bot
 * table deals on, as its bots wait for nobody; any other table waits for its
 * players to start the next hand.
 * @param {Id} gameId
 * @returns {Game | undefined}
 */
export function loadSavedGame(gameId) {
  const game = readSavedGame(gameId);
  if (!game) return;
  disconnectPlayers(game);
  if (game.kind === "bots") Actions.start(game);
  return game;
}

/**
 * Nobody is connected to a table just loaded but its bots.
 * @param {Game} game
 */
function disconnectPlayers(game) {
  for (const seat of game.seats) {
    if (!seat.empty) seat.disconnected = !seat.player.bot;
  }
}

/**
 * A table its tournament's save holds, with nobody connected to it yet.
 * @param {unknown} value
 * @param {string} label
 * @returns {Game}
 */
export function parseSavedTable(value, label) {
  const game = parseFileValue(SavedGame, value, label);
  disconnectPlayers(game);
  return game;
}

/**
 * Brings the table's save in line with a change made to the table in memory.
 * Between hands the table is saved as it is. In the middle of a hand, which
 * reaches the save only once it is recorded, the change is made to the save.
 * @param {Game} game
 * @param {(saved: Game) => void} change
 */
export function resaveGame(game, change) {
  try {
    if (isBetweenHands(game)) {
      saveGame(game);
      return;
    }
    const saved = readSavedGame(game.id);
    if (!saved) return;
    change(saved);
    replaceSave(
      savedGamePath(game.id),
      JSON.stringify({ version: SAVED_GAME_VERSION, game: saved }),
    );
  } catch (err) {
    logger.error("game save failed", { err, game: { tableId: game.id } });
  }
}

/** @param {Game} game */
export function saveLeavingMemory(game) {
  if (game.kind === "mtt") return;
  if (!isBetweenHands(game)) {
    logger.warn("hand in progress lost", {
      game: { tableId: game.id, handNumber: game.handNumber },
    });
    return;
  }
  try {
    saveGame(game);
  } catch (err) {
    logger.error("game save failed", { err, game: { tableId: game.id } });
  }
}
