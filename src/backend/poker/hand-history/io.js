/* eslint-disable no-restricted-syntax -- OHH/OTS files require explicit null for selected absent fields. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { toDollars } from "./to-cents.js";
import { parseTournamentSummary } from "./parse-tournament-summary.js";
import { parseRecordedHand } from "./parse.js";
import * as logger from "../../logger.js";
import { toSeatNumber } from "../seat-index.js";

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
 * @property {Array<{ id: string, seat: import('../seat-index.js').SeatNumber, name: string|null, starting_stack: number, is_sitting_out?: boolean|null }>} players
 * @property {OHHHand['rounds']} rounds
 * @property {Array<{ number: number, amount: number, winning_hand: string|null, winning_cards: import("../deck.js").Card[]|null, player_wins: Array<{ player_id: string, win_amount: number, contributed_rake: number }> }>} pots
 * @property {boolean} [tournament]
 * @property {OHHHand['tournament_info']} [tournament_info]
 */

/**
 * Converts file-level nullable fields to app-level undefined fields, taking
 * seats from the hand as parsed.
 * @param {OHHHandFile} hand
 * @param {ParsedRecordedHand} parsed
 * @returns {OHHHand}
 */
function normalizeFromFile(hand, parsed) {
  const pots = parsed.pots.map((pot, i) => {
    const winningCards = hand.pots[i]?.winning_cards;
    return {
      ...pot,
      amount: toDollars(pot.amount),
      player_wins: pot.player_wins.map((win) => ({
        ...win,
        win_amount: toDollars(win.win_amount),
        contributed_rake: toDollars(win.contributed_rake),
      })),
      ...(winningCards ? { winning_cards: winningCards } : {}),
    };
  });
  const players = parsed.players.map(
    ({ starting_stack, is_sitting_out, ...player }) => ({
      ...player,
      starting_stack: toDollars(starting_stack),
      ...(is_sitting_out ? { is_sitting_out } : {}),
    }),
  );
  return {
    ...hand,
    dealer_seat: parsed.dealer_seat,
    ante_amount: toDollars(parsed.ante_amount),
    players,
    pots,
  };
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
 * When the game last recorded a hand, if it has a history.
 * @param {Id} gameId
 * @returns {number | undefined}
 */
export function handHistoryChangedAt(gameId) {
  return statSync(`${getDataDir()}/${gameId}.ohh`, { throwIfNoEntry: false })
    ?.mtimeMs;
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

  return readRecords(await readFile(filePath, "utf8"), gameId).map(
    ({ text, hand }) => normalizeFromFile(JSON.parse(text).ohh, hand),
  );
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
