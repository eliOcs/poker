/* eslint-disable no-restricted-syntax -- OHH/OTS files require explicit null for selected absent fields. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { isValidCard } from "../deck.js";
import { parseTournamentSummary } from "./parse-tournament-summary.js";
import { parseRecordedHand } from "./parse.js";
import * as logger from "../../logger.js";
import {
  parseSeatNumber,
  parseTableSize,
  toSeatNumber,
} from "../seat-index.js";

/**
 * @typedef {import('../types.js').Cents} Cents
 * @typedef {import('./index.js').OHHHand} OHHHand
 * @typedef {import('../tournament-summary.js').OTSSummary} OTSSummary
 * @typedef {import('./parse-tournament-summary.js').ParsedTournamentSummary} ParsedTournamentSummary
 * @typedef {import('./parse.js').ParsedRecordedHand} ParsedRecordedHand
 * @typedef {import('../../id.js').Id} Id
 * @typedef {import('../deck.js').Card} Card
 */

/**
 * OHH file representation where `winning_cards` can be explicitly null.
 * @typedef {object} OHHHandFile
 * @property {string} spec_version
 * @property {string} site_name
 * @property {string} game_number
 * @property {string} start_date_utc
 * @property {string} game_type
 * @property {{ bet_type: string }} bet_limit
 * @property {number} table_size
 * @property {import('../seat-index.js').SeatNumber} dealer_seat
 * @property {number} small_blind_amount
 * @property {number} big_blind_amount
 * @property {number} ante_amount
 * @property {Array<{ id: string, seat: import('../seat-index.js').SeatNumber, name: string|null, starting_stack: number, is_sitting_out?: unknown }>} players
 * @property {Array<Omit<OHHHand['rounds'][number], 'cards' | 'actions'> & { cards?: unknown, actions: Array<Omit<OHHHand['rounds'][number]['actions'][number], 'cards'> & { cards?: unknown }> }>} rounds
 * @property {Array<{ number: number, amount: number, winning_hand: string|null, winning_cards: string[]|null, player_wins: Array<{ player_id: string, win_amount: number, contributed_rake: number }> }>} pots
 * @property {boolean} [tournament]
 * @property {OHHHand['tournament_info']} [tournament_info]
 */

/**
 * Converts file-level nullable fields to app-level undefined fields.
 * @param {OHHHandFile} hand
 * @returns {OHHHand}
 */
function normalizeFromFile(hand) {
  const pots = hand.pots.map((pot) => {
    const { winning_cards, ...rest } = pot;
    /** @type {OHHHand['pots'][number]} */
    const normalized = {
      ...rest,
    };
    if (winning_cards !== null) {
      normalized.winning_cards = winning_cards;
    }
    return normalized;
  });
  const rounds = hand.rounds.map((round) => readRound(round, hand.game_number));
  return { ...hand, ...readSeats(hand), rounds, pots };
}

/**
 * @param {OHHHandFile['rounds'][number]} round
 * @param {string} gameNumber
 * @returns {OHHHand['rounds'][number]}
 */
function readRound(round, gameNumber) {
  const { cards, actions, ...rest } = round;
  return {
    ...rest,
    ...(cards === undefined ? {} : { cards: readCards(cards, gameNumber) }),
    actions: actions.map((action) => {
      const { cards: actionCards, ...actionRest } = action;
      return actionCards === undefined
        ? actionRest
        : { ...actionRest, cards: readCards(actionCards, gameNumber) };
    }),
  };
}

/**
 * @param {unknown} cards
 * @param {string} gameNumber
 * @returns {Card[]}
 */
function readCards(cards, gameNumber) {
  if (!Array.isArray(cards)) {
    throw new Error(`invalid cards ${String(cards)} in ${gameNumber}`);
  }
  return cards.map((card) => {
    if (typeof card !== "string" || !isValidCard(card)) {
      throw new Error(`invalid card ${String(card)} in ${gameNumber}`);
    }
    return card;
  });
}

/**
 * @param {OHHHandFile} hand
 * @returns {Pick<OHHHand, "dealer_seat" | "players">}
 */
function readSeats(hand) {
  const { game_number } = hand;
  const table_size = parseTableSize(
    hand.table_size,
    `table_size in ${game_number}`,
  );
  return {
    dealer_seat: parseSeatNumber(
      hand.dealer_seat,
      table_size,
      `dealer_seat in ${game_number}`,
    ),
    players: hand.players.map(({ is_sitting_out, ...p }) => ({
      ...p,
      seat: parseSeatNumber(
        p.seat,
        table_size,
        `player.seat in ${game_number}`,
      ),
      ...(readSittingOut(is_sitting_out ?? undefined, game_number)
        ? { is_sitting_out: /** @type {const} */ (true) }
        : {}),
    })),
  };
}

/**
 * @param {unknown} value
 * @param {string} gameNumber
 * @returns {boolean}
 */
function readSittingOut(value, gameNumber) {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new Error(`invalid player.is_sitting_out in ${gameNumber}`);
  }
  return value;
}

/**
 * Converts app-level undefined fields to file-level null fields.
 * @param {OHHHand} hand
 * @returns {OHHHandFile}
 */
function denormalizeForFile(hand) {
  const pots = hand.pots.map((pot) => ({
    ...pot,
    winning_cards: pot.winning_cards ?? null,
  }));
  return {
    ...hand,
    dealer_seat: toSeatNumber(hand.dealer_seat),
    players: hand.players.map((p) => ({ ...p, seat: toSeatNumber(p.seat) })),
    pots,
  };
}

/**
 * Gets the data directory path
 * @returns {string}
 */
export function getDataDir() {
  return process.env.DATA_DIR ?? "data";
}

/**
 * Writes a hand to the .ohh file
 * @param {Id} gameId
 * @param {OHHHand} hand
 */
export function writeHandToFile(gameId, hand) {
  const dataDir = getDataDir();
  mkdirSync(dataDir, { recursive: true });

  const filePath = `${dataDir}/${gameId}.ohh`;
  const content = JSON.stringify({ ohh: denormalizeForFile(hand) }) + "\n\n";

  completeLastRecord(filePath, gameId);
  appendFileSync(filePath, content, "utf8");
}

/**
 * @param {string} filePath
 * @param {Id} gameId
 */
function completeLastRecord(filePath, gameId) {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, "utf8");
  if (endsWithRecordSeparator(content)) return;
  const separators = [...content.matchAll(/\n\s*\n/g)].at(-1);
  const end = separators ? separators.index + separators[0].length : 0;
  const last = content.slice(end).trim();
  if (last === "") return;
  if (isJson(last)) {
    parseRecordedHand(JSON.parse(last)?.ohh, gameId);
    appendFileSync(filePath, "\n\n", "utf8");
    return;
  }
  logger.warn("unfinished last hand history entry dropped", {
    game: { tableId: gameId },
  });
  truncateSync(filePath, Buffer.byteLength(content.slice(0, end)));
}

/** @param {string} text */
function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads all hands from a game's .ohh file
 * @param {Id} gameId
 * @returns {Promise<OHHHand[]>}
 */
export async function readHandsFromFile(gameId) {
  const dataDir = getDataDir();
  const filePath = `${dataDir}/${gameId}.ohh`;

  if (!existsSync(filePath)) {
    return [];
  }

  return parseHandsFile(await readFile(filePath, "utf8"));
}

/**
 * @param {string} content
 * @returns {OHHHand[]}
 */
function parseHandsFile(content) {
  return content
    .split("\n\n")
    .filter(Boolean)
    .map((line) => normalizeFromFile(JSON.parse(line).ohh));
}

/**
 * The recorded hands of a game, validated and in hand order.
 * @param {Id} gameId
 * @returns {Promise<ParsedRecordedHand[]>}
 */
export async function readRecordedHands(gameId) {
  const filePath = `${getDataDir()}/${gameId}.ohh`;
  if (!existsSync(filePath)) return [];
  return parseRecordedHands(await readFile(filePath, "utf8"), gameId);
}

/**
 * The recorded hands of a game that has a history file, validated and in
 * hand order.
 * @param {string} gameId
 * @returns {ParsedRecordedHand[]}
 */
export function readRecordedHandsSync(gameId) {
  return parseRecordedHands(
    readFileSync(`${getDataDir()}/${gameId}.ohh`, "utf8"),
    gameId,
  );
}

/** @param {string} content */
function endsWithRecordSeparator(content) {
  return /\n\s*\n\s*$/.test(content);
}

/**
 * @param {string} content
 * @param {string} gameId
 * @returns {ParsedRecordedHand[]}
 */
function parseRecordedHands(content, gameId) {
  return readRecords(content, gameId)
    .map(({ hand }) => hand)
    .sort((a, b) => a.handNumber - b.handNumber);
}

/**
 * The records of a history file with the hands they hold, apart from a
 * last one that a write cut short.
 * @param {string} content
 * @param {string} gameId
 * @returns {{ text: string, hand: ParsedRecordedHand }[]}
 */
function readRecords(content, gameId) {
  const blocks = content
    .split(/\n\s*\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const last = blocks.at(-1);
  const cutShort =
    last !== undefined && !endsWithRecordSeparator(content) && !isJson(last);
  if (cutShort) {
    logger.warn("unfinished last hand history entry ignored", {
      game: { tableId: gameId },
      recovery: { entryIndex: blocks.length - 1 },
    });
  }
  return (cutShort ? blocks.slice(0, -1) : blocks).map((text) => ({
    text,
    hand: parseRecordedHand(JSON.parse(text)?.ohh, gameId),
  }));
}

/**
 * Rewrites player ids in a game's hand history file.
 * @param {Id} gameId
 * @param {Id} fromPlayerId
 * @param {Id} toPlayerId
 * @returns {boolean} true when the file was updated
 */
export function rewritePlayerIdInHandHistory(gameId, fromPlayerId, toPlayerId) {
  if (fromPlayerId === toPlayerId) {
    throw new Error("Cannot rewrite hand history to the same player id");
  }

  const dataDir = getDataDir();
  const filePath = `${dataDir}/${gameId}.ohh`;
  if (!existsSync(filePath)) {
    return false;
  }

  const fromLiteral = JSON.stringify(fromPlayerId);
  const toLiteral = JSON.stringify(toPlayerId);
  const content = readFileSync(filePath, "utf8");
  const rewritten = readRecords(content, gameId)
    .map(({ text, hand }) =>
      hand.players.some(({ id }) => id === toPlayerId)
        ? text
        : text.replaceAll(fromLiteral, toLiteral),
    )
    .map((text) => `${text}\n\n`)
    .join("");
  if (rewritten === content) return false;

  writeFileSync(filePath, rewritten, "utf8");
  return true;
}

/**
 * @param {Id} gameId
 * @param {number} handNumber
 * @returns {Promise<OHHHand|undefined>}
 */
export async function getHand(gameId, handNumber) {
  const hands = await readHandsFromFile(gameId);
  return hands.find((h) => h.game_number === `${gameId}-${handNumber}`);
}

/**
 * Gets all hands for a game (for list endpoint)
 * @param {Id} gameId
 * @returns {Promise<OHHHand[]>}
 */
export async function getAllHands(gameId) {
  return readHandsFromFile(gameId);
}

/**
 * Writes a tournament summary to the .ots file
 * @param {Id} gameId
 * @param {OTSSummary} summary
 */
export async function writeTournamentSummary(gameId, summary) {
  const dataDir = getDataDir();
  await mkdir(dataDir, { recursive: true });

  const filePath = `${dataDir}/${gameId}.ots`;
  const content = JSON.stringify({ ots: summary }, null, 2);

  await writeFile(filePath, content, "utf8");
}

/**
 * Reads a tournament summary from the .ots file
 * @param {Id} gameId
 * @returns {Promise<ParsedTournamentSummary|undefined>}
 */
export async function readTournamentSummary(gameId) {
  const filePath = `${getDataDir()}/${gameId}.ots`;

  if (!existsSync(filePath)) {
    return;
  }

  return parseTournamentSummary(
    JSON.parse(await readFile(filePath, "utf8")).ots,
    gameId,
  );
}

/**
 * Reads a tournament summary from the .ots file synchronously.
 * @param {Id} gameId
 * @returns {ParsedTournamentSummary|undefined}
 */
export function readTournamentSummarySync(gameId) {
  const filePath = `${getDataDir()}/${gameId}.ots`;

  if (!existsSync(filePath)) {
    return;
  }

  return parseTournamentSummary(
    JSON.parse(readFileSync(filePath, "utf8")).ots,
    gameId,
  );
}
