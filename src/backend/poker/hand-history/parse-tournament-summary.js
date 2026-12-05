import {
  parseArray,
  parseDollars,
  parseIntAtLeast,
  parseIsoUtcTimestamp,
  parseNonEmptyString,
  parsePositiveFiniteNumber,
  parseRecord,
  parseString,
} from "./parse-values.js";
import { toCents } from "./to-cents.js";

/**
 * @typedef {import('../types.js').Cents} Cents
 * @typedef {import('../tournament-summary.js').OTSSummary} OTSSummary
 * @typedef {import('../tournament-summary.js').OTSRebuy} OTSRebuy
 * @typedef {{ player_name: string, finish_position: number, still_playing: false, prize: Cents }} ParsedOTSFinish
 * @typedef {{ type: "STT" | "MTT", rebuy_cost?: undefined, tournament_rebuys?: undefined }
 *   | { type: "MTT", rebuy_cost: Cents, tournament_rebuys: OTSRebuy[] }} ParsedOTSRebuys
 * @typedef {Omit<OTSSummary,
 *   "type" | "currency" | "buyin_amount" | "fee_amount" | "initial_stack" | "prize_pool" |
 *   "tournament_finishes_and_winnings" | "rebuy_cost" | "tournament_rebuys"
 * > & {
 *   currency: "USD",
 *   buyin_amount: Cents,
 *   fee_amount: Cents,
 *   initial_stack: Cents,
 *   prize_pool: Cents,
 *   tournament_finishes_and_winnings: ParsedOTSFinish[],
 * } & ParsedOTSRebuys} ParsedTournamentSummary
 */

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Cents}
 */
function parseCents(value, label) {
  return toCents(parseDollars(value, label));
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {"STT" | "MTT"}
 */
function parseSummaryType(value, label) {
  if (value !== "STT" && value !== "MTT") throw new Error(`invalid ${label}`);
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {ParsedOTSFinish}
 */
function parseFinish(value, label) {
  const finish = parseRecord(value, label);
  if (finish.still_playing !== false) {
    throw new Error(`invalid ${label}.still_playing`);
  }
  return {
    player_name: parseNonEmptyString(
      finish.player_name,
      `${label}.player_name`,
    ),
    finish_position: parseIntAtLeast(
      finish.finish_position,
      1,
      `${label}.finish_position`,
    ),
    still_playing: false,
    prize: parseCents(finish.prize, `${label}.prize`),
  };
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {OTSRebuy}
 */
function parseRebuy(value, label) {
  const rebuy = parseRecord(value, label);
  return {
    player_name: parseNonEmptyString(rebuy.player_name, `${label}.player_name`),
    rebuys: parseIntAtLeast(rebuy.rebuys, 0, `${label}.rebuys`),
  };
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {OTSSummary["speed"]}
 */
function parseSpeed(value, label) {
  const speed = parseRecord(value, label);
  return {
    type: parseNonEmptyString(speed.type, `${label}.type`),
    round_time: parsePositiveFiniteNumber(
      speed.round_time,
      `${label}.round_time`,
    ),
  };
}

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
 * @param {unknown} value
 * @param {string} label
 * @returns {ParsedOTSFinish[]}
 */
function parseFinishes(value, label) {
  const finishes = parseArray(value, label).map((finish) =>
    parseFinish(finish, `finish in ${label}`),
  );
  if (!finishes.some((finish) => finish.finish_position === 1)) {
    throw new Error(`${label} must have a winner`);
  }
  return finishes;
}

/**
 * @param {Record<string, unknown>} summary
 * @param {"STT" | "MTT"} type
 * @param {string[]} flags
 * @param {string} label
 * @returns {ParsedOTSRebuys}
 */
function parseRebuys(summary, type, flags, label) {
  if (type !== "MTT" || !flags.includes("Re-Entry")) {
    if (
      summary.tournament_rebuys !== undefined ||
      summary.rebuy_cost !== undefined
    ) {
      throw new Error(`${label} records rebuys outside a re-entry MTT`);
    }
    return { type };
  }
  const rebuys = parseArray(
    summary.tournament_rebuys,
    `${label}.tournament_rebuys`,
  ).map((rebuy) => parseRebuy(rebuy, `rebuy in ${label}`));
  requireOneEntryPerPlayer(rebuys, `${label}.tournament_rebuys`);
  return {
    type,
    rebuy_cost: parseCents(summary.rebuy_cost, `${label}.rebuy_cost`),
    tournament_rebuys: rebuys,
  };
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
 * @param {unknown} value
 * @param {string} label
 * @returns {Cents}
 */
function parsePositiveCents(value, label) {
  const cents = parseCents(value, label);
  if (cents === 0) throw new Error(`invalid ${label}`);
  return cents;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {"USD"}
 */
function parseCurrency(value, label) {
  if (value !== "USD") throw new Error(`invalid ${label}`);
  return value;
}

/**
 * @param {unknown} raw - the `ots` object of a summary file
 * @param {string} tournamentId - the id the file is named after
 * @returns {ParsedTournamentSummary}
 */
export function parseTournamentSummary(raw, tournamentId) {
  const label = `summary of ${tournamentId}`;
  const summary = parseRecord(raw, label);
  if (summary.tournament_number !== tournamentId) {
    throw new Error(`invalid ${label}.tournament_number`);
  }
  const flags = parseArray(summary.flags, `${label}.flags`).map((flag) =>
    parseString(flag, `flag in ${label}`),
  );
  const type = parseSummaryType(summary.type, `${label}.type`);
  const playerCount = parseIntAtLeast(
    summary.player_count,
    1,
    `${label}.player_count`,
  );
  /**
   * @template T
   * @param {(value: unknown, label: string) => T} parse
   * @param {string} name
   */
  const field = (parse, name) => parse(summary[name], `${label}.${name}`);
  /** @type {ParsedTournamentSummary} */
  const parsed = {
    spec_version: field(parseString, "spec_version"),
    site_name: field(parseString, "site_name"),
    tournament_number: tournamentId,
    tournament_name: field(parseString, "tournament_name"),
    start_date_utc: field(parseIsoUtcTimestamp, "start_date_utc"),
    end_date_utc: field(parseIsoUtcTimestamp, "end_date_utc"),
    currency: field(parseCurrency, "currency"),
    buyin_amount: field(parseCents, "buyin_amount"),
    fee_amount: field(parseCents, "fee_amount"),
    initial_stack: field(parsePositiveCents, "initial_stack"),
    flags,
    speed: field(parseSpeed, "speed"),
    prize_pool: field(parseCents, "prize_pool"),
    player_count: playerCount,
    tournament_finishes_and_winnings: parseFinishes(
      summary.tournament_finishes_and_winnings,
      `${label}.tournament_finishes_and_winnings`,
    ),
    ...parseRebuys(summary, type, flags, label),
  };
  if (type === "MTT") requireMttEntrantsListedOnce(parsed, label);
  return parsed;
}
