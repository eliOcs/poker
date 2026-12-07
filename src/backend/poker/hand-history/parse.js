/* eslint-disable no-restricted-syntax -- OHH file format uses explicit null for absent player names and winning hands. */
import * as z from "zod";
import {
  addSafeCents,
  CONTRIBUTION_ACTION_TAGS,
  isContributionActionTag,
  recordContributionAction,
} from "./contributions.js";
import {
  Card,
  DollarsAsCents,
  parseFileValue,
  UtcTimestamp,
} from "./ohh-values.js";
import {
  MIN_TABLE_SIZE,
  parseSeatNumber,
  parseTableSize,
  toSeatNumber,
} from "../seat-index.js";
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
 */

/**
 * @typedef {"Fold" | "Check" | "Dealt Cards" | "Shows Cards" | "Mucks Cards" | "Sits Out" | "Stand Up" | "Sit Down"} NoAmountActionTag
 * @typedef {{ action_number: number, player_id: Id, action: ContributionActionTag, amount: Cents }} ParsedContributionAction
 * @typedef {{ action_number: number, player_id: Id, action: NoAmountActionTag, amount?: never }} ParsedNoAmountAction
 * @typedef {ParsedContributionAction | ParsedNoAmountAction} ParsedOHHAction
 * @typedef {{ id: Id, seat: SeatIndex, name: string | null, starting_stack: Cents, is_sitting_out?: boolean }} ParsedOHHPlayer
 * @typedef {{ id: number, street: ReplayStreet, actions: ParsedOHHAction[] }} ParsedOHHRound
 * @typedef {{ number: number, amount: Cents, winning_hand: string | null, player_wins: Array<{ player_id: Id, win_amount: Cents, contributed_rake: Cents }> }} ParsedOHHPot
 */

const Text = z.string().min(1);
const NullableText = z
  .string()
  .nullish()
  .transform((text) => text ?? null);

const absent = z.never().optional();

const actionFields = {
  action_number: z.int().min(1),
  player_id: Text,
};

const noAmount = { amount: absent, is_allin: absent };

const OHHAction = z.discriminatedUnion("action", [
  z.object({
    ...actionFields,
    action: z.enum(CONTRIBUTION_ACTION_TAGS),
    amount: DollarsAsCents,
    is_allin: z.boolean().optional(),
    cards: absent,
  }),
  z.object({
    ...actionFields,
    ...noAmount,
    action: z.literal("Dealt Cards"),
    cards: z.array(Card).length(2),
  }),
  z.object({
    ...actionFields,
    ...noAmount,
    action: z.literal("Shows Cards"),
    cards: z.array(Card).min(1).max(2),
  }),
  z.object({
    ...actionFields,
    ...noAmount,
    action: z.enum([
      "Fold",
      "Check",
      "Mucks Cards",
      "Sits Out",
      "Stand Up",
      "Sit Down",
    ]),
    cards: absent,
  }),
]);

const roundFields = { id: z.int().min(0), actions: z.array(OHHAction) };

const OHHRound = z.discriminatedUnion("street", [
  z.object({
    ...roundFields,
    street: z.literal(["Preflop", "Showdown"]),
    cards: absent,
  }),
  z.object({
    ...roundFields,
    street: z.literal("Flop"),
    cards: z.array(Card).length(3),
  }),
  z.object({
    ...roundFields,
    street: z.literal(["Turn", "River"]),
    cards: z.array(Card).length(1),
  }),
]);

const OHHPot = z.object({
  number: z.int().min(0),
  amount: DollarsAsCents,
  winning_hand: NullableText,
  winning_cards: z.array(Card).nullish(),
  player_wins: z.array(
    z.object({
      player_id: Text,
      win_amount: DollarsAsCents,
      contributed_rake: DollarsAsCents.default(0),
    }),
  ),
});

/** Older hands name a speed by its label. */
const SpeedType = z.string().transform((type, ctx) => {
  if (Tournament.isValidTournamentSpeed(type)) return type;
  const preset = Tournament.TOURNAMENT_SPEED_PRESETS.find(
    ({ label }) => label === type,
  );
  if (preset) return preset.value;
  ctx.issues.push({
    code: "custom",
    message: `unsupported Sit & Go speed: ${type}`,
    input: type,
  });
  return z.NEVER;
});

const OHHTournamentInfo = z.object({
  tournament_number: Text,
  name: Text,
  start_date_utc: UtcTimestamp,
  currency: Text,
  buyin_amount: DollarsAsCents,
  fee_amount: DollarsAsCents,
  initial_stack: DollarsAsCents,
  type: z.enum(["SnG", "MTT"]),
  speed: z.object({ type: SpeedType, round_time: z.number().positive() }),
});

const OHHHandShape = z.object({
  spec_version: z.string().optional(),
  site_name: z.string().optional(),
  game_number: Text,
  start_date_utc: UtcTimestamp.optional(),
  game_type: z.enum(["Holdem", "Hold'em"]).optional(),
  bet_limit: z.object({ bet_type: z.literal("NL") }).optional(),
  table_name: z.string().optional(),
  table_size: z.unknown(),
  dealer_seat: z.unknown(),
  small_blind_amount: DollarsAsCents,
  big_blind_amount: DollarsAsCents,
  ante_amount: DollarsAsCents.default(0),
  players: z.array(
    z.object({
      id: Text,
      seat: z.unknown(),
      name: NullableText,
      starting_stack: DollarsAsCents,
      is_sitting_out: z.boolean().nullish(),
    }),
  ),
  rounds: z.array(OHHRound).min(1),
  pots: z.array(OHHPot),
  tournament: z.boolean().optional(),
  tournament_info: OHHTournamentInfo.optional(),
});

/**
 * @param {Pick<z.output<typeof OHHHandShape>, "tournament" | "tournament_info">} fields
 * @param {z.core.$RefinementCtx} ctx
 * @returns {TournamentFields}
 */
function tournamentFields({ tournament, tournament_info }, ctx) {
  if (tournament === false && tournament_info === undefined) {
    return { tournament };
  }
  if (tournament !== false && tournament_info !== undefined) {
    return tournament ? { tournament, tournament_info } : { tournament_info };
  }
  if (tournament === undefined) return {};
  ctx.issues.push({
    code: "custom",
    message: tournament
      ? "missing tournament_info"
      : "inconsistent tournament_info",
    input: tournament_info,
    path: ["tournament_info"],
  });
  return z.NEVER;
}

const OHHHand = OHHHandShape.transform(
  ({ tournament, tournament_info, ...hand }, ctx) => ({
    ...hand,
    tournamentFields: tournamentFields({ tournament, tournament_info }, ctx),
  }),
);

/** @typedef {z.output<typeof OHHHand>} OHHHandShapeType */

/**
 * @param {string} gameNumber
 * @param {Id} expectedGameId
 * @returns {number} the hand's number
 */
function checkGameNumber(gameNumber, expectedGameId) {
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
  return handNumber;
}

/**
 * @param {OHHHandShapeType["players"]} entries
 * @param {string} gameNumber
 * @param {import("../seat-index.js").TableSize} tableSize
 * @returns {{ players: ParsedOHHPlayer[], dealtInIds: Set<Id> }}
 */
function checkPlayers(entries, gameNumber, tableSize) {
  /** @type {Set<number>} */
  const seenSeats = new Set();
  /** @type {Set<Id>} */
  const playerIds = new Set();
  /** @type {Set<Id>} */
  const dealtInIds = new Set();
  const players = entries.map(
    ({ id, seat: seatNumber, name, starting_stack, is_sitting_out }) => {
      if (playerIds.has(id)) {
        throw new Error(`duplicate player.id ${id} in ${gameNumber}`);
      }
      playerIds.add(id);
      const seat = parseSeatNumber(
        seatNumber,
        tableSize,
        `player.seat in ${gameNumber}`,
      );
      if (seenSeats.has(seat)) {
        throw new Error(
          `invalid player.seat ${toSeatNumber(seat)} in ${gameNumber}`,
        );
      }
      seenSeats.add(seat);
      if (is_sitting_out !== true) dealtInIds.add(id);
      return {
        id,
        seat,
        name,
        starting_stack,
        ...(is_sitting_out == null ? {} : { is_sitting_out }),
      };
    },
  );
  if (dealtInIds.size < MIN_TABLE_SIZE) {
    throw new Error(
      `fewer than ${MIN_TABLE_SIZE} players dealt in ${gameNumber}`,
    );
  }
  return { players, dealtInIds };
}

/**
 * @param {OHHHandShapeType["rounds"]} entries
 * @param {string} gameNumber
 * @param {Set<Id>} dealtInIds
 * @returns {ParsedOHHRound[]}
 */
function checkRounds(entries, gameNumber, dealtInIds) {
  const seenStreets = new Set();
  return entries.map(({ id, street, actions }) => {
    if (seenStreets.has(street)) throw new Error(`duplicate street ${street}`);
    seenStreets.add(street);
    return {
      id,
      street,
      actions: actions.map(({ action_number, player_id, ...action }) => {
        if (!dealtInIds.has(player_id)) {
          throw new Error(
            `action by ${player_id}, who was not dealt in, in ${gameNumber}`,
          );
        }
        return action.amount === undefined
          ? { action_number, player_id, action: action.action }
          : {
              action_number,
              player_id,
              action: action.action,
              amount: action.amount,
            };
      }),
    };
  });
}

/**
 * @param {OHHHandShapeType["pots"]} entries
 * @param {string} gameNumber
 * @param {Set<Id>} dealtInIds
 * @returns {ParsedOHHPot[]}
 */
function checkPots(entries, gameNumber, dealtInIds) {
  const ctx = `in ${gameNumber}`;
  return entries.map(({ number, amount, winning_hand, player_wins }) => {
    for (const { player_id } of player_wins) {
      if (!dealtInIds.has(player_id)) {
        throw new Error(
          `pot won by ${player_id}, who was not dealt in, ${ctx}`,
        );
      }
    }
    const accountedCents = player_wins.reduce((sum, win) => {
      const withWin = addSafeCents(sum, win.win_amount, `pot ${ctx}`);
      return addSafeCents(withWin, win.contributed_rake, `pot ${ctx}`);
    }, 0);
    if (accountedCents !== amount) {
      throw new Error(`pot payouts do not match pot amount ${ctx}`);
    }
    return { number, amount, winning_hand, player_wins };
  });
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
 * @typedef {(
 *   | { tournament?: false, tournament_info?: never }
 *   | { tournament?: true, tournament_info: ParsedTournamentInfo }
 * )} TournamentFields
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
 * } & TournamentFields & { table_name?: string }} ParsedRecordedHand
 */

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
 * @param {OHHHandShapeType} hand
 */
function checkBlinds({ small_blind_amount, big_blind_amount, game_number }) {
  const ctx = `in ${game_number}`;
  if (big_blind_amount <= 0) {
    throw new Error(`big_blind_amount must be positive ${ctx}`);
  }
  if (small_blind_amount <= 0 || small_blind_amount > big_blind_amount) {
    throw new Error(`invalid small_blind_amount ${ctx}`);
  }
}

/**
 * @param {unknown} raw
 * @param {Id} expectedGameId
 * @returns {ParsedRecordedHand}
 */
export function parseRecordedHand(raw, expectedGameId) {
  const hand = parseFileValue(OHHHand, raw, `hand of ${expectedGameId}`);
  const { game_number } = hand;
  const handNumber = checkGameNumber(game_number, expectedGameId);
  const table_size = parseTableSize(
    hand.table_size,
    `table_size in ${game_number}`,
  );
  const dealer_seat = parseSeatNumber(
    hand.dealer_seat,
    table_size,
    `dealer_seat in ${game_number}`,
  );
  checkBlinds(hand);
  const { players, dealtInIds } = checkPlayers(
    hand.players,
    game_number,
    table_size,
  );
  const rounds = checkRounds(hand.rounds, game_number, dealtInIds);
  const pots = checkPots(hand.pots, game_number, dealtInIds);
  const contributions = validateHandAccounting(
    players,
    rounds,
    pots,
    game_number,
  );
  return {
    handNumber,
    contributions,
    ...(hand.spec_version === undefined
      ? {}
      : { spec_version: hand.spec_version }),
    ...(hand.site_name === undefined ? {} : { site_name: hand.site_name }),
    game_number,
    ...(hand.start_date_utc === undefined
      ? {}
      : { start_date_utc: hand.start_date_utc }),
    ...(hand.game_type === undefined ? {} : { game_type: hand.game_type }),
    ...(hand.bet_limit === undefined ? {} : { bet_limit: hand.bet_limit }),
    table_size,
    dealer_seat,
    small_blind_amount: hand.small_blind_amount,
    big_blind_amount: hand.big_blind_amount,
    ante_amount: hand.ante_amount,
    players,
    rounds,
    pots,
    ...(hand.table_name === undefined ? {} : { table_name: hand.table_name }),
    ...hand.tournamentFields,
  };
}
