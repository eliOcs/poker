/* eslint-disable no-restricted-syntax -- OHH/OTS files require explicit null for selected absent fields. */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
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
 * @property {Array<{ id: string, seat: import('../seat-index.js').SeatNumber, name: string|null, starting_stack: number }>} players
 * @property {Array<Omit<OHHHand['rounds'][number], 'cards' | 'actions'> & { cards?: unknown, actions: Array<Omit<OHHHand['rounds'][number]['actions'][number], 'cards'> & { cards?: unknown }> }>} rounds
 * @property {Array<{ number: number, amount: number, winning_hand: string|null, winning_cards: string[]|null, player_wins: Array<{ player_id: string, win_amount: number, contributed_rake: number }> }>} pots
 * @property {boolean} [tournament]
 * @property {OHHHand['tournament_info']} [tournament_info]
 */

// FIFO cache for recent hands
const CACHE_LIMIT = 1000;
/** @type {Map<string, OHHHand>} */
const cache = new Map();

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
    players: hand.players.map((p) => ({
      ...p,
      seat: parseSeatNumber(
        p.seat,
        table_size,
        `player.seat in ${game_number}`,
      ),
    })),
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
export async function writeHandToFile(gameId, hand) {
  const dataDir = getDataDir();
  await mkdir(dataDir, { recursive: true });

  const filePath = `${dataDir}/${gameId}.ohh`;
  const content = JSON.stringify({ ohh: denormalizeForFile(hand) }) + "\n\n";

  await appendFile(filePath, content, "utf8");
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
  const blocks = content
    .split(/\n\s*\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  /** @type {ParsedRecordedHand[]} */
  const hands = [];

  for (const [i, block] of blocks.entries()) {
    let parsed;
    try {
      parsed = JSON.parse(block);
    } catch (err) {
      if (i < blocks.length - 1 || endsWithRecordSeparator(content)) throw err;
      logger.warn("unfinished last hand history entry ignored", {
        game: { tableId: gameId },
        recovery: { entryIndex: i },
        error: { message: err.message },
      });
      continue;
    }
    hands.push(parseRecordedHand(parsed?.ohh, gameId));
  }

  hands.sort((a, b) => a.handNumber - b.handNumber);
  return hands;
}

/**
 * Rewrites player ids in a game's hand history file.
 * @param {Id} gameId
 * @param {Id} fromPlayerId
 * @param {Id} toPlayerId
 * @returns {Promise<boolean>} true when the file was updated
 */
export async function rewritePlayerIdInHandHistory(
  gameId,
  fromPlayerId,
  toPlayerId,
) {
  if (fromPlayerId === toPlayerId) {
    throw new Error("Cannot rewrite hand history to the same player id");
  }

  const dataDir = getDataDir();
  const filePath = `${dataDir}/${gameId}.ohh`;
  if (!existsSync(filePath)) {
    return false;
  }

  const originalContent = await readFile(filePath, "utf8");
  const fromLiteral = JSON.stringify(fromPlayerId);
  const toLiteral = JSON.stringify(toPlayerId);
  const rewrittenContent = originalContent.replaceAll(fromLiteral, toLiteral);

  if (rewrittenContent === originalContent) return false;

  await writeFile(filePath, rewrittenContent, "utf8");

  const hands = await readHandsFromFile(gameId);
  for (const hand of hands) {
    addToCache(hand.game_number, hand);
  }

  return true;
}

/**
 * Adds a hand to the cache
 * @param {string} cacheKey
 * @param {OHHHand} hand
 */
export function addToCache(cacheKey, hand) {
  cache.set(cacheKey, structuredClone(hand));

  // Evict oldest if over limit
  if (cache.size > CACHE_LIMIT) {
    cache.delete(/** @type {string} */ (cache.keys().next().value));
  }
}

/**
 * Gets a hand from cache or file
 * @param {Id} gameId
 * @param {number} handNumber
 * @returns {Promise<OHHHand|undefined>}
 */
export async function getHand(gameId, handNumber) {
  const cacheKey = `${gameId}-${handNumber}`;

  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const hands = await readHandsFromFile(gameId);
  const hand = hands.find((h) => h.game_number === `${gameId}-${handNumber}`);

  if (hand) addToCache(cacheKey, hand);

  return hand;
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
 * Clears the cache (for testing)
 */
export function clearCache() {
  cache.clear();
}

/**
 * Gets cache size (for testing)
 * @returns {number}
 */
export function getCacheSize() {
  return cache.size;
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
