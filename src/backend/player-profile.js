import { calculateNetResult } from "./poker/hand-history/contributions.js";
import * as Store from "./store.js";
import * as Ranking from "./poker/ranking.js";
import { readSavedGame } from "./poker/saved-game.js";
import {
  readHandsFromFile,
  readTournamentSummary,
} from "./poker/hand-history/io.js";
import { getUserAvatarRevision } from "./avatar.js";
import { getBotAvatar, isBotTableHand } from "./bot-roster.js";
import { getCoachAvatar } from "./learn-coach.js";
import { wasDealtIn } from "./poker/hand-history/index.js";
import { getTournamentNetWinnings } from "./mtt-view.js";

/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/hand-history/index.js').OHHHand} OHHHand
 * @typedef {import('./poker/types.js').Cents} Cents
 * @typedef {import('./id.js').Id} Id
 * @typedef {(tournamentId: string) => import('./mtt.js').ManagedTournament|undefined} GetLiveTournament
 */

/**
 * @typedef {object} RecentGame
 * @property {Id} gameId
 * @property {Id} tableId
 * @property {Id} [tournamentId]
 * @property {"cash"|"sitngo"|"mtt"} gameType
 * @property {Cents} netWinnings
 * @property {number} handsPlayed
 * @property {string} lastPlayedAt
 * @property {number} lastHandNumber
 */

/**
 * @typedef {object} PlayerProfile
 * @property {Id} id
 * @property {string} name
 * @property {boolean} online
 * @property {string} [lastSeenAt]
 * @property {string} joinedAt
 * @property {Cents} totalNetWinnings
 * @property {number} totalHands
 * @property {RecentGame[]} recentGames
 * @property {string} [avatarRevision]
 */

/**
 * @param {Map<string, Game>} games
 * @param {string} playerId
 * @param {GetLiveTournament} getLiveTournament - Running MTTs, which only memory holds
 * @returns {Promise<PlayerProfile|void>}
 */
export async function getPlayerProfile(games, playerId, getLiveTournament) {
  const user = Store.loadUserProfile(playerId);
  const totals = await summarizePlayerHistory(playerId, getLiveTournament);

  if (!user && totals.totalHands === 0) return;

  const avatarRevision = user ? getUserAvatarRevision(user) : undefined;
  return {
    id: playerId,
    name: resolvePlayerName(user, totals.hands, playerId),
    online: isPlayerOnline(games, playerId),
    lastSeenAt: user?.updatedAt,
    joinedAt: resolveJoinedAt(user, totals.hands),
    totalNetWinnings: totals.totalNetWinnings,
    totalHands: totals.totalHands,
    recentGames: totals.recentGames,
    ...(avatarRevision ? { avatarRevision } : {}),
  };
}

/**
 * The avatar a player chose, or the one a bot or the coach was given.
 * @param {string} playerId
 * @returns {import('../shared/avatar.js').AvatarConfiguration|undefined}
 */
export function findPlayerAvatar(playerId) {
  return (
    getBotAvatar(playerId) ??
    getCoachAvatar(playerId) ??
    Store.loadUserProfile(playerId)?.settings.avatar
  );
}

/**
 * @param {Store.UserProfile|void} user
 * @param {OHHHand[]} hands
 * @param {string} playerId
 * @returns {string}
 */
function resolvePlayerName(user, hands, playerId) {
  if (user?.name) return user.name;
  const historyName = findLatestPlayerName(hands, playerId);
  if (historyName) return historyName;
  return playerId;
}

/**
 * @param {Store.UserProfile|void} user
 * @param {OHHHand[]} hands
 * @returns {string}
 */
function resolveJoinedAt(user, hands) {
  return user ? user.createdAt : findFirstSeenAt(hands);
}

/**
 * @param {Map<string, Game>} games
 * @param {string} playerId
 * @returns {boolean}
 */
function isPlayerOnline(games, playerId) {
  for (const game of games.values()) {
    for (const seat of game.seats) {
      if (!seat.empty && seat.player.id === playerId && !seat.disconnected) {
        return true;
      }
    }
  }

  return false;
}

/**
 * @param {string} playerId
 * @param {GetLiveTournament} getLiveTournament
 * @returns {Promise<{ totalNetWinnings: Cents, totalHands: number, hands: OHHHand[], recentGames: RecentGame[] }>}
 */
async function summarizePlayerHistory(playerId, getLiveTournament) {
  /** @type {OHHHand[]} */
  const matchingHands = [];
  let totalNetWinnings = 0;
  /** @type {RecentGame[]} */
  const recentGames = [];
  const mttTournamentLinks = Store.listPlayerTournaments(playerId);
  const mttTournamentIds = new Set(
    mttTournamentLinks.map((link) => link.tournamentId),
  );

  for (const tableLink of listPlayerHistoryTables(playerId)) {
    if (
      tableLink.tournamentId &&
      mttTournamentIds.has(tableLink.tournamentId)
    ) {
      continue;
    }

    const summary = await summarizeTableHistory(
      tableLink,
      playerId,
      getLiveTournament,
    );
    if (!summary) continue;

    matchingHands.push(...summary.hands);
    totalNetWinnings += summary.recentGame.netWinnings;
    recentGames.push(summary.recentGame);
  }

  for (const tournamentLink of mttTournamentLinks) {
    const summary = await summarizeMttHistory(
      tournamentLink,
      playerId,
      getLiveTournament,
    );
    if (!summary) continue;

    matchingHands.push(...summary.hands);
    totalNetWinnings += summary.recentGame.netWinnings;
    recentGames.push(summary.recentGame);
  }

  recentGames.sort((a, b) => {
    const dateCompare = b.lastPlayedAt.localeCompare(a.lastPlayedAt);
    if (dateCompare !== 0) return dateCompare;
    return (b.tournamentId ?? b.tableId).localeCompare(
      a.tournamentId ?? a.tableId,
    );
  });

  return {
    totalNetWinnings,
    totalHands: matchingHands.length,
    hands: matchingHands,
    recentGames,
  };
}

/**
 * @param {OHHHand} hand
 * @returns {number}
 */
function parseHandNumber(hand) {
  const { game_number: gameNumber } = hand;
  return parseInt(gameNumber.slice(gameNumber.lastIndexOf("-") + 1), 10);
}

/**
 * @param {OHHHand[]} hands - at least one
 * @returns {OHHHand}
 */
function latestHand(hands) {
  return hands.reduce((latest, hand) =>
    isLater(hand, latest) ? hand : latest,
  );
}

/**
 * @param {OHHHand} hand
 * @param {OHHHand} other
 */
function isLater(hand, other) {
  if (hand.start_date_utc !== other.start_date_utc) {
    return hand.start_date_utc > other.start_date_utc;
  }
  return parseHandNumber(hand) > parseHandNumber(other);
}

/**
 * @param {OHHHand[]} hands
 * @param {string} playerId
 * @returns {string|void}
 */
function findLatestPlayerName(hands, playerId) {
  for (const hand of hands.toReversed()) {
    const player = hand.players.find((entry) => entry.id === playerId);
    if (player?.name) return player.name;
  }

  return;
}

/**
 * @param {OHHHand[]} hands - at least one
 * @returns {string}
 */
function findFirstSeenAt(hands) {
  return hands
    .map((hand) => hand.start_date_utc)
    .reduce((first, date) => (date < first ? date : first));
}

/**
 * A finished MTT's result is in its summary. A running one lives only in
 * memory, not in its tables' histories, so it reports the lobby's projection.
 * @param {string} tournamentId
 * @param {string} playerId
 * @param {GetLiveTournament} getLiveTournament
 * @returns {Promise<Cents>}
 */
async function calculateMttNetResult(
  tournamentId,
  playerId,
  getLiveTournament,
) {
  const summary = await readTournamentSummary(tournamentId);
  if (summary) {
    return calculateTournamentSummaryNetResult(summary, playerId);
  }

  // A restart ends a running MTT without a summary: it has no result.
  const tournament = getLiveTournament(tournamentId);
  return tournament ? getTournamentNetWinnings(tournament, playerId) : 0;
}

/**
 * A Sit & Go is its one table, saved after every hand, so a running one ranks
 * its players from its save.
 * @param {string} tableId
 * @param {string} playerId
 * @returns {Promise<Cents>}
 */
async function calculateSitAndGoNetResult(tableId, playerId) {
  const summary = await readTournamentSummary(tableId);
  if (summary) {
    return calculateTournamentSummaryNetResult(summary, playerId);
  }

  const game = readSavedGame(tableId);
  const ranking = game
    ? Ranking.computeRankings(game).find((entry) => entry.playerId === playerId)
    : undefined;
  return ranking?.netWinnings ?? 0;
}

/**
 * @param {import('./poker/hand-history/parse-tournament-summary.js').ParsedTournamentSummary} summary
 * @param {string} playerId
 * @returns {Cents}
 */
function calculateTournamentSummaryNetResult(summary, playerId) {
  const rebuys =
    summary.tournament_rebuys?.find((rebuy) => rebuy.player_name === playerId)
      ?.rebuys ?? 0;
  const rebuyCost = summary.rebuy_cost ?? 0;
  const finish = summary.tournament_finishes_and_winnings.find(
    (entry) => entry.player_name === playerId,
  );

  if (!finish) {
    return 0;
  }

  return (
    finish.prize -
    summary.buyin_amount -
    summary.fee_amount -
    rebuyCost * rebuys
  );
}

/**
 * @param {Id} playerId
 * @returns {Store.PlayerTableLink[]}
 */
function listPlayerHistoryTables(playerId) {
  return Store.listPlayerTables(playerId);
}

/**
 * @param {RecentGame["gameType"]} gameType
 * @param {Store.PlayerTableLink} tableLink
 * @param {OHHHand[]} playerHands
 * @param {Id} playerId
 * @param {GetLiveTournament} getLiveTournament
 * @returns {Promise<Cents>}
 */
async function calculateTableNetResult(
  gameType,
  tableLink,
  playerHands,
  playerId,
  getLiveTournament,
) {
  if (gameType === "cash") {
    return playerHands.reduce(
      (total, hand) => total + calculateNetResult(hand, playerId),
      0,
    );
  }
  if (gameType === "mtt" && tableLink.tournamentId) {
    return calculateMttNetResult(
      tableLink.tournamentId,
      playerId,
      getLiveTournament,
    );
  }
  return calculateSitAndGoNetResult(tableLink.tableId, playerId);
}

/**
 * @param {Store.PlayerTableLink} tableLink
 * @param {Id} playerId
 * @param {GetLiveTournament} getLiveTournament
 * @returns {Promise<{ hands: OHHHand[], recentGame: RecentGame }|void>}
 */
async function summarizeTableHistory(tableLink, playerId, getLiveTournament) {
  const hands = await readHandsFromFile(tableLink.tableId);
  // Practice against bots is not a result: profiles show games with people.
  if (hands.some(isBotTableHand)) return;
  const playerHands = hands.filter((hand) => wasDealtIn(hand, playerId));
  if (playerHands.length === 0) return;

  const lastPlayedHand = latestHand(playerHands);

  const gameType = resolveGameType(playerHands);
  const netWinnings = await calculateTableNetResult(
    gameType,
    tableLink,
    playerHands,
    playerId,
    getLiveTournament,
  );

  return {
    hands: playerHands,
    recentGame: {
      gameId: tableLink.tableId,
      tableId: tableLink.tableId,
      ...(gameType === "mtt" && tableLink.tournamentId
        ? { tournamentId: tableLink.tournamentId }
        : {}),
      gameType,
      netWinnings,
      handsPlayed: playerHands.length,
      lastPlayedAt: lastPlayedHand.start_date_utc,
      lastHandNumber: parseHandNumber(lastPlayedHand),
    },
  };
}

/**
 * @param {Store.PlayerTournamentLink} tournamentLink
 * @param {Id} playerId
 * @param {GetLiveTournament} getLiveTournament
 * @returns {Promise<{ hands: OHHHand[], recentGame: RecentGame }|void>}
 */
async function summarizeMttHistory(
  tournamentLink,
  playerId,
  getLiveTournament,
) {
  const tableLinks = Store.listPlayerTablesForTournament(
    playerId,
    tournamentLink.tournamentId,
  );
  const sourceTableLinks =
    tableLinks.length > 0
      ? tableLinks
      : [
          {
            tableId: tournamentLink.lastTableId,
            tournamentId: tournamentLink.tournamentId,
            lastHandNumber: tournamentLink.lastHandNumber,
            lastPlayedAt: tournamentLink.lastPlayedAt,
          },
        ];

  /** @type {Map<OHHHand, Id>} */
  const tableOfHand = new Map();
  for (const { tableId } of sourceTableLinks) {
    const hands = await readHandsFromFile(tableId);
    for (const hand of hands.filter((h) => wasDealtIn(h, playerId))) {
      tableOfHand.set(hand, tableId);
    }
  }
  const playerHands = [...tableOfHand.keys()];

  if (playerHands.length === 0) return;
  const lastPlayedHand = latestHand(playerHands);
  const lastTableId = /** @type {Id} */ (tableOfHand.get(lastPlayedHand));

  return {
    hands: playerHands,
    recentGame: {
      gameId: lastTableId,
      tableId: lastTableId,
      tournamentId: tournamentLink.tournamentId,
      gameType: "mtt",
      netWinnings: await calculateMttNetResult(
        tournamentLink.tournamentId,
        playerId,
        getLiveTournament,
      ),
      handsPlayed: playerHands.length,
      lastPlayedAt: lastPlayedHand.start_date_utc,
      lastHandNumber: parseHandNumber(lastPlayedHand),
    },
  };
}

/**
 * @param {OHHHand[]} hands - from one table, at least one
 * @returns {"cash"|"sitngo"|"mtt"}
 */
function resolveGameType([hand]) {
  const type = /** @type {OHHHand} */ (hand).tournament_info?.type;
  if (type === undefined) return "cash";
  return type === "MTT" ? "mtt" : "sitngo";
}
