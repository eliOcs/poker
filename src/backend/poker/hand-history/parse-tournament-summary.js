import * as z from "zod";
import { DollarsAsCents, UtcTimestamp } from "./ohh-values.js";

/**
 * @typedef {import('../tournament-summary.js').OTSRebuy} OTSRebuy
 * @typedef {z.output<typeof OTSFinish>} ParsedOTSFinish
 * @typedef {{ type: "STT" | "MTT", rebuy_cost?: undefined, tournament_rebuys?: undefined }
 *   | { type: "MTT", rebuy_cost: Cents, tournament_rebuys: OTSRebuy[] }} ParsedOTSRebuys
 * @typedef {import('../types.js').Cents} Cents
 * @typedef {Omit<z.output<typeof OTSSummary>, "type" | "rebuy_cost" | "tournament_rebuys"> & ParsedOTSRebuys} ParsedTournamentSummary
 */

const OTSFinish = z.object({
  player_name: z.string().min(1),
  finish_position: z.int().min(1),
  still_playing: z.literal(false),
  prize: DollarsAsCents,
});

const OTSRebuy = z.object({
  player_name: z.string().min(1),
  rebuys: z.int().min(0),
});

const OTSSummary = z.object({
  spec_version: z.string(),
  site_name: z.string(),
  tournament_number: z.string(),
  tournament_name: z.string(),
  start_date_utc: UtcTimestamp,
  end_date_utc: UtcTimestamp,
  currency: z.literal("USD"),
  buyin_amount: DollarsAsCents,
  fee_amount: DollarsAsCents,
  initial_stack: DollarsAsCents.refine(
    (cents) => cents > 0,
    "must be positive",
  ),
  type: z.enum(["STT", "MTT"]),
  flags: z.array(z.string()),
  speed: z.object({
    type: z.string().min(1),
    round_time: z.number().positive(),
  }),
  prize_pool: DollarsAsCents,
  player_count: z.int().min(1),
  tournament_finishes_and_winnings: z
    .array(OTSFinish)
    .refine(
      (finishes) => finishes.some((finish) => finish.finish_position === 1),
      "must have a winner",
    ),
  rebuy_cost: DollarsAsCents.optional(),
  tournament_rebuys: z.array(OTSRebuy).optional(),
});

/**
 * @param {{ player_name: string }[]} entries
 * @param {string} label
 */
function requireOneEntryPerPlayer(entries, label) {
  const players = new Set(entries.map((entry) => entry.player_name));
  if (players.size !== entries.length) {
    throw new Error(`${label} lists a player twice`);
  }
}

/**
 * Only a re-entry MTT records rebuys, and it records both their cost and
 * who rebought.
 * @param {z.output<typeof OTSSummary>} summary
 * @param {string} label
 * @returns {ParsedTournamentSummary}
 */
function withRebuys(summary, label) {
  const { type, flags, rebuy_cost, tournament_rebuys, ...fields } = summary;
  if (type !== "MTT" || !flags.includes("Re-Entry")) {
    if (tournament_rebuys !== undefined || rebuy_cost !== undefined) {
      throw new Error(`${label} records rebuys outside a re-entry MTT`);
    }
    return { ...fields, flags, type };
  }
  if (tournament_rebuys === undefined || rebuy_cost === undefined) {
    throw new Error(`${label} needs its tournament_rebuys and rebuy_cost`);
  }
  requireOneEntryPerPlayer(tournament_rebuys, `${label}.tournament_rebuys`);
  return { ...fields, flags, type, rebuy_cost, tournament_rebuys };
}

/**
 * Sit & Go summaries cannot be held to this: they once named players by
 * display name, count players before late entrants are seated, and may
 * place two players first when a sitting-out player wins.
 * @param {ParsedTournamentSummary} summary
 * @param {string} label
 */
function requireMttEntrantsListedOnce(summary, label) {
  const finishes = summary.tournament_finishes_and_winnings;
  requireOneEntryPerPlayer(finishes, label);
  const winners = finishes.filter((finish) => finish.finish_position === 1);
  if (
    winners.length !== 1 ||
    finishes.length !== summary.player_count ||
    finishes.some((finish) => finish.finish_position > summary.player_count)
  ) {
    throw new Error(`${label} must place each of its players once`);
  }
  const entrants = new Set(finishes.map((finish) => finish.player_name));
  for (const rebuy of summary.tournament_rebuys ?? []) {
    if (!entrants.has(rebuy.player_name)) {
      throw new Error(`${label} records a rebuy by a player it does not list`);
    }
  }
}

/**
 * @param {unknown} raw - the `ots` object of a summary file
 * @param {string} tournamentId - the id the file is named after
 * @returns {ParsedTournamentSummary}
 */
export function parseTournamentSummary(raw, tournamentId) {
  const label = `summary of ${tournamentId}`;
  const result = OTSSummary.safeParse(raw);
  if (!result.success) {
    throw new Error(`invalid ${label}: ${z.prettifyError(result.error)}`);
  }
  const summary = result.data;
  if (summary.tournament_number !== tournamentId) {
    throw new Error(`invalid ${label}.tournament_number`);
  }
  const parsed = withRebuys(summary, label);
  if (parsed.type === "MTT") requireMttEntrantsListedOnce(parsed, label);
  return parsed;
}
