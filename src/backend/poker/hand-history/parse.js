/* eslint-disable no-restricted-syntax -- OHH file format uses explicit null for absent player names and winning hands. */
import {
  addSafeCents,
  isContributionActionTag,
  recordContributionAction,
} from "./contributions.js";
import { toCents } from "./io.js";
import {
  MIN_TABLE_SIZE,
  parseSeatNumber,
  parseTableSize,
  toSeatNumber,
} from "../seat-index.js";
import { getReplayStreet } from "./replay.js";
import * as Tournament from "../../../shared/tournament.js";

/**
 * @typedef {import("../../id.js").Id} Id
 * @typedef {import("../types.js").Cents} Cents
 * @typedef {import("../seat-index.js").SeatIndex} SeatIndex
 * @typedef {import("./contributions.js").ContributionActionTag} ContributionActionTag
 * @typedef {import("./index.js").OHHHand} OHHHand
 * @typedef {import("./index.js").OHHTournamentInfo} OHHTournamentInfo
 * @typedef {import("./replay.js").ReplayStreet} ReplayStreet
 * @typedef {import("../../../shared/tournament.js").TournamentSpeed} TournamentSpeed
 * @typedef {"NL"} BetType
 * @typedef {"Holdem" | "Hold'em"} GameType
 * @typedef {"SnG" | "MTT"} TournamentType
 */

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const VALID_GAME_TYPES = new Set(["Holdem", "Hold'em"]);
const VALID_TOURNAMENT_TYPES = new Set(["SnG", "MTT"]);
const NO_AMOUNT_OHH_ACTIONS = new Set([
  "Fold",
  "Check",
  "Dealt Cards",
  "Shows Cards",
  "Mucks Cards",
  "Sits Out",
  "Stand Up",
  "Sit Down",
]);

/**
 * @typedef {"Fold" | "Check" | "Dealt Cards" | "Shows Cards" | "Mucks Cards" | "Sits Out" | "Stand Up" | "Sit Down"} NoAmountActionTag
 * @typedef {{ action_number: number, player_id: Id, action: ContributionActionTag, amount: Cents }} ParsedContributionAction
 * @typedef {{ action_number: number, player_id: Id, action: NoAmountActionTag, amount?: never }} ParsedNoAmountAction
 * @typedef {ParsedContributionAction | ParsedNoAmountAction} ParsedOHHAction
 */

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
function parseRecord(value, label) {
  if (typeof value !== "object" || !value || Array.isArray(value)) {
    throw new Error(`invalid ${label}`);
  }
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {unknown[]}
 */
function parseArray(value, label) {
  if (!Array.isArray(value)) throw new Error(`invalid ${label}`);
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function parseNonEmptyString(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`invalid ${label}`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function parseString(value, label) {
  if (typeof value !== "string") throw new Error(`invalid ${label}`);
  return value;
}

/**
 * @param {unknown} value
 * @param {number} min
 * @param {string} label
 * @param {number} [max]
 * @returns {number}
 */
function parseIntAtLeast(value, min, label, max = Number.MAX_SAFE_INTEGER) {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(`invalid ${label}`);
  }
  return value;
}

const MAX_SAFE_DOLLARS = Number.MAX_SAFE_INTEGER / 100;

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {number}
 */
function parsePositiveFiniteNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`invalid ${label}`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Cents}
 */
function parseDollarsToCents(value, label) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > MAX_SAFE_DOLLARS
  ) {
    throw new Error(`invalid ${label}`);
  }
  const cents = toCents(value);
  if (!Number.isSafeInteger(cents)) throw new Error(`invalid ${label}`);
  return cents;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string | null}
 */
function parseNullableString(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(`invalid ${label}`);
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function parseIsoUtcTimestamp(value, label) {
  const text = parseNonEmptyString(value, label);
  const ms = ISO_UTC_RE.test(text) ? Date.parse(text) : Number.NaN;
  if (
    Number.isNaN(ms) ||
    !new Date(ms).toISOString().startsWith(text.slice(0, 19))
  ) {
    throw new Error(`invalid ${label}`);
  }
  return text;
}

/**
 * @param {unknown} value
 * @param {Id} expectedGameId
 * @returns {{ gameNumber: string, handNumber: number }}
 */
function parseGameNumber(value, expectedGameId) {
  const gameNumber = parseNonEmptyString(value, "game_number");
  const match = gameNumber.match(/^(.*)-(\d+)$/);
  if (!match || match[1] !== expectedGameId) {
    throw new Error(
      `game_number ${gameNumber} does not belong to game ${expectedGameId}`,
    );
  }
  const handNumber = Number(match[2]);
  if (
    !Number.isSafeInteger(handNumber) ||
    handNumber >= Number.MAX_SAFE_INTEGER
  ) {
    throw new Error(`hand number out of safe integer range in ${gameNumber}`);
  }
  return { gameNumber, handNumber };
}

/**
 * @typedef {{ id: Id, seat: SeatIndex, name: string | null, starting_stack: Cents }} ParsedOHHPlayer
 */

/**
 * @param {unknown} raw
 * @param {string} gameNumber
 * @param {import("../seat-index.js").TableSize} tableSize
 * @returns {{ players: ParsedOHHPlayer[], playerIds: Set<Id> }}
 */
function parseRecordedPlayers(raw, gameNumber, tableSize) {
  /** @type {Set<number>} */
  const seenSeats = new Set();
  /** @type {Set<Id>} */
  const playerIds = new Set();
  const players = parseArray(raw, `players in ${gameNumber}`).map((entry) => {
    const p = parseRecord(entry, `player in ${gameNumber}`);
    const id = parseNonEmptyString(p.id, `player.id in ${gameNumber}`);
    if (playerIds.has(id)) {
      throw new Error(`duplicate player.id ${id} in ${gameNumber}`);
    }
    playerIds.add(id);
    const seat = parseSeatNumber(
      p.seat,
      tableSize,
      `player.seat in ${gameNumber}`,
    );
    if (seenSeats.has(seat)) {
      throw new Error(
        `invalid player.seat ${toSeatNumber(seat)} in ${gameNumber}`,
      );
    }
    seenSeats.add(seat);
    return {
      id,
      seat,
      name: parseNullableString(p.name, `player.name in ${gameNumber}`),
      starting_stack: parseDollarsToCents(
        p.starting_stack,
        `starting_stack in ${gameNumber}`,
      ),
    };
  });
  if (players.length < MIN_TABLE_SIZE) {
    throw new Error(`fewer than ${MIN_TABLE_SIZE} players in ${gameNumber}`);
  }
  return { players, playerIds };
}

/**
 * @param {unknown} entry
 * @param {string} gameNumber
 * @param {Set<Id>} playerIds
 * @returns {ParsedOHHAction}
 */
function parseRecordedAction(entry, gameNumber, playerIds) {
  const a = parseRecord(entry, `action in ${gameNumber}`);
  const action = parseNonEmptyString(a.action, `action tag in ${gameNumber}`);
  const player_id = parseNonEmptyString(
    a.player_id,
    `action.player_id in ${gameNumber}`,
  );
  if (!playerIds.has(player_id)) {
    throw new Error(`unknown action player_id ${player_id} in ${gameNumber}`);
  }
  const action_number = parseIntAtLeast(
    a.action_number,
    1,
    `action_number in ${gameNumber}`,
  );
  if (isContributionActionTag(action)) {
    return {
      action_number,
      player_id,
      action,
      amount: parseDollarsToCents(a.amount, `action.amount in ${gameNumber}`),
    };
  }
  if (!NO_AMOUNT_OHH_ACTIONS.has(action)) {
    throw new Error(`unknown action tag ${action} in ${gameNumber}`);
  }
  if (a.amount !== undefined) {
    throw new Error(`unexpected amount on ${action} in ${gameNumber}`);
  }
  return {
    action_number,
    player_id,
    action: /** @type {NoAmountActionTag} */ (action),
  };
}

/**
 * @typedef {object} ParsedOHHRound
 * @property {number} id
 * @property {ReplayStreet} street
 * @property {ParsedOHHAction[]} actions
 */

/**
 * @param {unknown} raw
 * @param {string} gameNumber
 * @param {Set<Id>} playerIds
 * @returns {ParsedOHHRound[]}
 */
function parseRecordedRounds(raw, gameNumber, playerIds) {
  const seenStreets = new Set();
  const rounds = parseArray(raw, `rounds in ${gameNumber}`).map((entry) => {
    const r = parseRecord(entry, `round in ${gameNumber}`);
    const street = getReplayStreet(r.street);
    if (seenStreets.has(street)) throw new Error(`duplicate street ${street}`);
    seenStreets.add(street);
    return {
      id: parseIntAtLeast(r.id, 0, `round.id in ${gameNumber}`),
      street,
      actions: parseArray(r.actions, `actions in ${gameNumber}`).map((act) =>
        parseRecordedAction(act, gameNumber, playerIds),
      ),
    };
  });
  if (rounds.length === 0) throw new Error(`missing rounds in ${gameNumber}`);
  return rounds;
}

/**
 * @typedef {{ number: number, amount: Cents, winning_hand: string | null, player_wins: Array<{ player_id: Id, win_amount: Cents, contributed_rake: Cents }> }} ParsedOHHPot
 */

/**
 * @param {unknown} raw
 * @param {string} gameNumber
 * @param {Set<Id>} playerIds
 * @returns {ParsedOHHPot[]}
 */
function parseRecordedPots(raw, gameNumber, playerIds) {
  const ctx = `in ${gameNumber}`;
  return parseArray(raw, `pots ${ctx}`).map((entry) => {
    const pot = parseRecord(entry, `pot ${ctx}`);
    const amount = parseDollarsToCents(pot.amount, `pot.amount ${ctx}`);
    const player_wins = parseArray(pot.player_wins, `player_wins ${ctx}`).map(
      (winEntry) => {
        const w = parseRecord(winEntry, `player_win ${ctx}`);
        const player_id = parseNonEmptyString(
          w.player_id,
          `win.player_id ${ctx}`,
        );
        if (!playerIds.has(player_id)) {
          throw new Error(`unknown win.player_id ${player_id} ${ctx}`);
        }
        return {
          player_id,
          win_amount: parseDollarsToCents(w.win_amount, `win_amount ${ctx}`),
          contributed_rake:
            w.contributed_rake === undefined
              ? 0
              : parseDollarsToCents(w.contributed_rake, `rake ${ctx}`),
        };
      },
    );
    const accountedCents = player_wins.reduce((sum, win) => {
      const withWin = addSafeCents(sum, win.win_amount, `pot ${ctx}`);
      return addSafeCents(withWin, win.contributed_rake, `pot ${ctx}`);
    }, 0);
    if (accountedCents !== amount) {
      throw new Error(`pot payouts do not match pot amount ${ctx}`);
    }
    return {
      number: parseIntAtLeast(pot.number, 0, `pot.number ${ctx}`),
      amount,
      winning_hand: parseNullableString(
        pot.winning_hand,
        `winning_hand ${ctx}`,
      ),
      player_wins,
    };
  });
}

/**
 * @param {unknown} raw
 * @param {string} gameNumber
 * @returns {{ bet_limit?: { bet_type: BetType } }}
 */
function parseBetLimit(raw, gameNumber) {
  if (raw === undefined) return {};
  const limit = parseRecord(raw, `bet_limit in ${gameNumber}`);
  const betType = parseNonEmptyString(
    limit.bet_type,
    `bet_limit.bet_type in ${gameNumber}`,
  );
  if (betType !== "NL") {
    throw new Error(
      `unsupported bet_limit.bet_type ${betType} in ${gameNumber}`,
    );
  }
  return { bet_limit: { bet_type: "NL" } };
}

/**
 * @typedef {Omit<OHHTournamentInfo, "buyin_amount" | "fee_amount" | "initial_stack" | "type" | "speed"> & {
 *   buyin_amount: Cents,
 *   fee_amount: Cents,
 *   initial_stack: Cents,
 *   speed: { type: TournamentSpeed, round_time: number },
 * }} ParsedTournamentInfoBase
 * @typedef {ParsedTournamentInfoBase & { type: "SnG" }} ParsedSitAndGoInfo
 * @typedef {ParsedTournamentInfoBase & { type: "MTT" }} ParsedMttInfo
 * @typedef {ParsedSitAndGoInfo | ParsedMttInfo} ParsedTournamentInfo
 */

/**
 * @param {unknown} value
 * @param {string} gameNumber
 * @returns {TournamentType}
 */
function parseTournamentType(value, gameNumber) {
  const type = parseNonEmptyString(
    value,
    `tournament_info.type in ${gameNumber}`,
  );
  if (!VALID_TOURNAMENT_TYPES.has(type)) {
    throw new Error(
      `unsupported tournament_info.type ${type} in ${gameNumber}`,
    );
  }
  return /** @type {TournamentType} */ (type);
}

/**
 * @param {unknown} value
 * @param {string} gameNumber
 * @returns {TournamentSpeed}
 */
function parseTournamentSpeed(value, gameNumber) {
  const speedType = parseNonEmptyString(
    value,
    `tournament_info.speed.type in ${gameNumber}`,
  );
  if (Tournament.isValidTournamentSpeed(speedType)) return speedType;
  const preset = Tournament.TOURNAMENT_SPEED_PRESETS.find(
    ({ label }) => label === speedType,
  );
  if (preset) return preset.value;
  throw new Error(`unsupported Sit & Go speed: ${speedType}`);
}

/**
 * @param {unknown} raw
 * @param {string} gameNumber
 * @returns {ParsedTournamentInfo}
 */
function parseTournamentInfo(raw, gameNumber) {
  const ctx = `tournament_info in ${gameNumber}`;
  const info = parseRecord(raw, ctx);
  const speed = parseRecord(info.speed, `${ctx}.speed`);
  const round_time = parsePositiveFiniteNumber(
    speed.round_time,
    `${ctx}.speed.round_time`,
  );
  return {
    tournament_number: parseNonEmptyString(info.tournament_number, ctx),
    name: parseNonEmptyString(info.name, ctx),
    start_date_utc: parseIsoUtcTimestamp(info.start_date_utc, ctx),
    currency: parseNonEmptyString(info.currency, ctx),
    buyin_amount: parseDollarsToCents(info.buyin_amount, ctx),
    fee_amount: parseDollarsToCents(info.fee_amount, ctx),
    initial_stack: parseDollarsToCents(info.initial_stack, ctx),
    type: parseTournamentType(info.type, gameNumber),
    speed: { type: parseTournamentSpeed(speed.type, gameNumber), round_time },
  };
}

/**
 * @typedef {(
 *   | { tournament?: false, tournament_info?: never }
 *   | { tournament?: true, tournament_info: ParsedTournamentInfo }
 * ) & { table_name?: string }} OptionalHandFields
 * @typedef {Omit<
 *   OHHHand,
 *   "spec_version" | "site_name" | "start_date_utc" | "game_type" | "bet_limit" | "small_blind_amount" | "big_blind_amount" | "ante_amount" | "players" | "rounds" | "pots" | "tournament" | "tournament_info"
 * > & {
 *   handNumber: number,
 *   contributions: Map<Id, Cents>,
 *   spec_version?: string,
 *   site_name?: string,
 *   start_date_utc?: string,
 *   game_type?: GameType,
 *   bet_limit?: { bet_type: BetType },
 *   small_blind_amount: Cents,
 *   big_blind_amount: Cents,
 *   ante_amount: Cents,
 *   players: ParsedOHHPlayer[],
 *   rounds: ParsedOHHRound[],
 *   pots: ParsedOHHPot[],
 * } & OptionalHandFields} ParsedRecordedHand
 */

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {boolean | undefined}
 */
function parseOptionalBoolean(value, label) {
  if (value === undefined) return;
  if (typeof value !== "boolean") throw new Error(`invalid ${label}`);
  return value;
}

/**
 * @param {Record<string, unknown>} h
 * @param {string} gameNumber
 * @returns {OptionalHandFields}
 */
function parseOptionalHandFields(h, gameNumber) {
  const ctx = `in ${gameNumber}`;
  const tableName =
    h.table_name === undefined
      ? {}
      : { table_name: parseString(h.table_name, `table_name ${ctx}`) };
  const tournament = parseOptionalBoolean(h.tournament, `tournament ${ctx}`);
  if (tournament === false) {
    if (h.tournament_info !== undefined) {
      throw new Error(`inconsistent tournament_info ${ctx}`);
    }
    return { ...tableName, tournament: false };
  }
  if (h.tournament_info !== undefined) {
    return {
      ...tableName,
      ...(tournament === true ? { tournament: true } : {}),
      tournament_info: parseTournamentInfo(h.tournament_info, gameNumber),
    };
  }
  if (tournament === true) throw new Error(`missing tournament_info ${ctx}`);
  return tableName;
}

/**
 * @param {unknown} value
 * @param {string} gameNumber
 * @returns {{ game_type?: GameType }}
 */
function parseGameType(value, gameNumber) {
  if (value === undefined) return {};
  const gameType = parseNonEmptyString(value, `game_type in ${gameNumber}`);
  if (!VALID_GAME_TYPES.has(gameType)) {
    throw new Error(`unsupported game_type ${gameType} in ${gameNumber}`);
  }
  return { game_type: /** @type {GameType} */ (gameType) };
}

/**
 * @param {ParsedOHHAction} action
 * @returns {action is ParsedContributionAction}
 */
function isParsedContributionAction(action) {
  return isContributionActionTag(action.action);
}

/**
 * @param {ParsedOHHRound[]} rounds
 * @returns {Map<Id, Cents>}
 */
function collectValidatedContributions(rounds) {
  /** @type {Map<Id, Cents>} */
  const contributions = new Map();
  for (const round of rounds) {
    /** @type {Map<Id, Cents>} */
    const roundTotals = new Map();
    for (const action of round.actions) {
      if (!isParsedContributionAction(action)) continue;
      recordContributionAction(
        contributions,
        roundTotals,
        action,
        action.amount,
        true,
      );
    }
  }
  return contributions;
}

/**
 * @param {ParsedOHHPot[]} pots
 * @param {string} gameNumber
 * @returns {Map<Id, Cents>}
 */
function collectValidatedWinnings(pots, gameNumber) {
  /** @type {Map<Id, Cents>} */
  const winnings = new Map();
  const label = `winnings in ${gameNumber}`;
  for (const pot of pots) {
    for (const win of pot.player_wins) {
      const total = addSafeCents(
        winnings.get(win.player_id) ?? 0,
        win.win_amount,
        label,
      );
      winnings.set(win.player_id, total);
    }
  }
  return winnings;
}

/**
 * @param {Iterable<Cents>} amounts
 * @param {string} label
 * @returns {Cents}
 */
function sumSafeCents(amounts, label) {
  let total = 0;
  for (const amount of amounts) total = addSafeCents(total, amount, label);
  return total;
}

/**
 * @param {ParsedOHHPlayer[]} players
 * @param {ParsedOHHRound[]} rounds
 * @param {ParsedOHHPot[]} pots
 * @param {string} gameNumber
 * @returns {Map<Id, Cents>}
 */
function validateHandAccounting(players, rounds, pots, gameNumber) {
  const contributions = collectValidatedContributions(rounds);
  const winnings = collectValidatedWinnings(pots, gameNumber);
  for (const player of players) {
    const contributed = contributions.get(player.id) ?? 0;
    if (contributed > player.starting_stack) {
      throw new Error(
        `player ${player.id} contributions exceed starting_stack in ${gameNumber}`,
      );
    }
    addSafeCents(
      player.starting_stack - contributed,
      winnings.get(player.id) ?? 0,
      `ending stack for ${player.id} in ${gameNumber}`,
    );
  }
  const totalContributed = sumSafeCents(
    contributions.values(),
    `contributions in ${gameNumber}`,
  );
  const totalPot = sumSafeCents(
    pots.map((pot) => pot.amount),
    `pots in ${gameNumber}`,
  );
  if (totalContributed <= 0) {
    throw new Error(`hand has no recorded contributions in ${gameNumber}`);
  }
  if (totalPot !== totalContributed) {
    throw new Error(
      `recorded pots (${totalPot}) do not match contributions (${totalContributed}) in ${gameNumber}`,
    );
  }
  return contributions;
}

/**
 * @param {Record<string, unknown>} h
 * @param {string} gameNumber
 * @returns {{ small_blind_amount: Cents, big_blind_amount: Cents, ante_amount: Cents }}
 */
function parseBlinds(h, gameNumber) {
  const ctx = `in ${gameNumber}`;
  const big_blind_amount = parseDollarsToCents(h.big_blind_amount, `bb ${ctx}`);
  if (big_blind_amount <= 0) {
    throw new Error(`big_blind_amount must be positive ${ctx}`);
  }
  const small_blind_amount = parseDollarsToCents(
    h.small_blind_amount,
    `sb ${ctx}`,
  );
  if (small_blind_amount <= 0 || small_blind_amount > big_blind_amount) {
    throw new Error(`invalid small_blind_amount ${ctx}`);
  }
  const ante_amount =
    h.ante_amount === undefined
      ? 0
      : parseDollarsToCents(h.ante_amount, `ante ${ctx}`);
  return { small_blind_amount, big_blind_amount, ante_amount };
}

/**
 * @param {unknown} raw
 * @param {Id} expectedGameId
 * @returns {ParsedRecordedHand}
 */
export function parseRecordedHand(raw, expectedGameId) {
  const h = parseRecord(raw, "hand");
  const { gameNumber: game_number, handNumber } = parseGameNumber(
    h.game_number,
    expectedGameId,
  );
  const table_size = parseTableSize(
    h.table_size,
    `table_size in ${game_number}`,
  );
  const dealer_seat = parseSeatNumber(
    h.dealer_seat,
    table_size,
    `dealer_seat in ${game_number}`,
  );
  const blinds = parseBlinds(h, game_number);
  const { players, playerIds } = parseRecordedPlayers(
    h.players,
    game_number,
    table_size,
  );
  const rounds = parseRecordedRounds(h.rounds, game_number, playerIds);
  const pots = parseRecordedPots(h.pots, game_number, playerIds);
  const contributions = validateHandAccounting(
    players,
    rounds,
    pots,
    game_number,
  );
  return {
    handNumber,
    contributions,
    ...(h.spec_version !== undefined
      ? {
          spec_version: parseString(
            h.spec_version,
            `spec_version in ${game_number}`,
          ),
        }
      : {}),
    ...(h.site_name !== undefined
      ? { site_name: parseString(h.site_name, `site_name in ${game_number}`) }
      : {}),
    game_number,
    ...(h.start_date_utc !== undefined
      ? {
          start_date_utc: parseIsoUtcTimestamp(
            h.start_date_utc,
            `start_date_utc in ${game_number}`,
          ),
        }
      : {}),
    ...parseGameType(h.game_type, game_number),
    ...parseBetLimit(h.bet_limit, game_number),
    table_size,
    dealer_seat,
    ...blinds,
    players,
    rounds,
    pots,
    ...parseOptionalHandFields(h, game_number),
  };
}
