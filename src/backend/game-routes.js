import * as PokerGame from "./poker/game.js";
import * as Store from "./store.js";
import { getPlayerProfile } from "./player-profile.js";
import { HttpError } from "./http-error.js";
import {
  CashTableRequest,
  TournamentRenameRequest,
  TournamentRequest,
  UserUpdateRequest,
} from "./game-requests.js";
import {
  FrontendErrorReport,
  logFrontendErrorReport,
} from "./client-error-reporting.js";
import { getTablePath } from "../shared/routes.js";
import { sendTournamentStartEmail } from "./email.js";
import { emailMttStart } from "./tournament-start-emails.js";
import { canonicalizeAvatar } from "../shared/avatar.js";
import { getAvatarRevision } from "./avatar.js";
import { getBotAvatar } from "./bot-roster.js";
import {
  getOrCreateUser,
  parseBody,
  respondWithJson,
  routeParam,
  syncUserToGames,
  rethrowTournamentError,
} from "./http-route-utils.js";

/**
 * @typedef {import('./http-route-utils.js').UserType} UserType
 * @typedef {import('./http-route-utils.js').Game} Game
 * @typedef {import('./id.js').Id} Id
 */

/**
 * @param {Map<Id, Game>} games
 * @param {Id} userId
 * @returns {string|void}
 */
export function findActiveGamePath(games, userId) {
  const liveGames = [...games.values()];
  for (let i = liveGames.length - 1; i >= 0; i -= 1) {
    const game = liveGames[i];
    if (!game || !isActiveGameForUser(game, userId)) continue;

    if (game.kind === "mtt") {
      return getTablePath("mtt", game.id, game.tournamentId);
    }

    return getTablePath(game.kind, game.id);
  }

  return;
}

/**
 * @param {Game} game
 * @param {Id} userId
 * @returns {boolean}
 */
function isActiveGameForUser(game, userId) {
  // A bot table is practice, not a game to send the player back to.
  if (game.kind === "bots") return false;
  const seat = findOccupiedSeatForUser(game, userId);
  return game.running && !!seat;
}

/**
 * @param {Game} game
 * @param {Id} userId
 * @returns {import('./poker/seat.js').OccupiedSeat|void}
 */
function findOccupiedSeatForUser(game, userId) {
  for (const seat of game.seats) {
    if (!seat.empty && seat.player.id === userId) return seat;
  }
  return;
}

/**
 * @param {import('./mtt.js').ManagedTournament|undefined} tournament
 * @param {UserType} user
 * @returns {Record<string, unknown>}
 */
function buildRegistrationLog(tournament, user) {
  return {
    tournamentId: tournament?.id,
    playerId: user.id,
    mode: tournament?.status === "running" ? "late" : "pre-start",
    level: tournament?.level,
    entryPeriodLevels: tournament?.entryPeriodLevels,
    result: "rejected",
  };
}

/** @param {import('./mtt.js').ManagedTournamentView} tournament */
function getRegistrationSeating(tournament) {
  if (tournament.status === "registration") return "pre-start";
  return tournament.currentPlayer.tableId ? "immediate" : "queued";
}

/**
 * @param {() => void} action
 * @param {(err: unknown) => void} [onError]
 */
function withTournamentErrors(action, onError) {
  try {
    action();
  } catch (err) {
    onError?.(err);
    rethrowTournamentError(err);
  }
}

/**
 * @param {import('./user.js').UserSettings} settings
 * @param {NonNullable<import('zod').output<typeof UserUpdateRequest>["settings"]>} updates
 * @returns {import('./user.js').UserSettings}
 */
function updateUserSettings(settings, updates) {
  const { avatar, ...preferences } = updates;
  const nextSettings = { ...settings, ...preferences };
  if (!("avatar" in updates)) return nextSettings;

  // eslint-disable-next-line no-restricted-syntax -- null removes the avatar
  if (avatar === null) {
    delete nextSettings.avatar;
    return nextSettings;
  }

  try {
    nextSettings.avatar = canonicalizeAvatar(avatar);
  } catch (error) {
    throw new HttpError(400, "Invalid avatar configuration", {
      body: {
        error: "Invalid avatar configuration",
        status: 400,
        detail: /** @type {Error} */ (error).message,
      },
    });
  }
  return nextSettings;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {import('../shared/avatar.js').AvatarConfiguration} avatar
 */
function respondWithAvatar(req, res, avatar) {
  const revision = getAvatarRevision(avatar);
  const etag = `"${revision}"`;
  const headers = {
    "cache-control": "public, max-age=0, must-revalidate",
    etag,
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, {
    ...headers,
    "content-type": "application/json",
  });
  res.end(JSON.stringify({ revision, avatar }));
}

/**
 * Creates game-related routes (user, cash, sitngo, mtt, player profiles)
 * @param {Record<string, UserType>} users
 * @param {Map<Id, Game>} games
 * @param {(gameId: Id) => void} broadcast
 * @param {{
 *   mttManager: ReturnType<typeof import('./mtt.js').createMttManager>,
 *   sendTournamentStartEmail?: typeof sendTournamentStartEmail,
 * }} services
 * @returns {import('./http-routes.js').Route[]}
 */
export function createGameRoutes(users, games, broadcast, services) {
  const sendStartEmail =
    services.sendTournamentStartEmail ?? sendTournamentStartEmail;
  return [
    {
      method: "GET",
      path: "/api/users/me",
      handler: ({ req, res, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const activeGamePath = findActiveGamePath(games, user.id);
        respondWithJson(res, {
          id: user.id,
          name: user.name,
          email: user.email,
          settings: user.settings,
          activeGamePath,
        });
      },
    },
    {
      method: "PUT",
      path: "/api/users/me",
      handler: async ({ req, res, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const data = await parseBody(req, UserUpdateRequest);
        if (data.settings) {
          user.settings = updateUserSettings(user.settings, data.settings);
        }
        if ("name" in data) user.name = data.name;

        Store.saveUser(user);
        syncUserToGames(user, games, broadcast);
        services.mttManager.syncUser(user);
        const activeGamePath = findActiveGamePath(games, user.id);

        respondWithJson(res, {
          id: user.id,
          name: user.name,
          email: user.email,
          settings: user.settings,
          activeGamePath,
        });
      },
    },
    {
      method: "POST",
      path: "/api/client-errors",
      handler: async ({ req, res, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const report = await parseBody(req, FrontendErrorReport);
        logFrontendErrorReport(req, user, report);
        res.writeHead(204);
        res.end();
      },
    },
    {
      method: "POST",
      path: "/cash",
      handler: async ({ req, res, log }) => {
        getOrCreateUser(req, res, users, log);
        const { seats, small, big } = await parseBody(req, CashTableRequest);
        const blinds = { ante: 0, small, big };
        const game = PokerGame.create({ blinds, seats, kind: "cash" });
        games.set(game.id, game);
        Object.assign(log.context, {
          game: {
            type: "cash",
            id: game.id,
            blinds: `${blinds.small}/${blinds.big}`,
            seats,
          },
        });
        respondWithJson(res, { id: game.id, type: "cash" });
      },
    },
    {
      method: "POST",
      path: "/sitngo",
      handler: async ({ req, res, log }) => {
        getOrCreateUser(req, res, users, log);
        const { seats, buyIn, speed } = await parseBody(req, TournamentRequest);
        const game = PokerGame.createTournament({
          seats,
          buyIn,
          speed,
        });
        games.set(game.id, game);
        Object.assign(log.context, {
          game: {
            type: "sitngo",
            id: game.id,
            seats,
            buyIn,
            speed,
            durationMinutes: game.tournament.durationMinutes,
            initialStack: game.tournament.initialStack,
          },
        });
        respondWithJson(res, { id: game.id, type: "sitngo" });
      },
    },
    {
      method: "POST",
      path: "/mtt",
      handler: async ({ req, res, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const {
          seats: tableSize,
          buyIn,
          speed,
        } = await parseBody(req, TournamentRequest);
        withTournamentErrors(() => {
          const id = services.mttManager.createTournament({
            owner: user,
            buyIn,
            tableSize,
            speed,
          });
          Object.assign(log.context, {
            tournament: {
              type: "mtt",
              id,
              ownerId: user.id,
              buyIn,
              tableSize,
              speed,
            },
          });
          respondWithJson(res, { id, type: "mtt" });
        });
      },
    },
    {
      method: "PUT",
      path: /^\/api\/mtt\/([a-z0-9]+)$/,
      handler: async ({ req, res, match, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const tournamentId = routeParam(match);
        const { name } = await parseBody(req, TournamentRenameRequest);
        withTournamentErrors(() => {
          const tournament = services.mttManager.renameTournament(
            tournamentId,
            name,
            user.id,
          );
          Object.assign(log.context, {
            tournament: { id: tournamentId, name: tournament.name },
          });
          respondWithJson(res, tournament);
        });
      },
    },
    {
      method: "GET",
      path: /^\/api\/players\/([a-z0-9]+)\/avatar$/,
      handler: ({ req, res, match, log }) => {
        getOrCreateUser(req, res, users, log);
        const playerId = routeParam(match);
        const avatar =
          getBotAvatar(playerId) ??
          Store.loadUserProfile(playerId)?.settings.avatar;
        if (!avatar) {
          throw new HttpError(404, "Avatar not found");
        }
        respondWithAvatar(req, res, avatar);
      },
    },
    {
      method: "GET",
      path: /^\/api\/mtt\/([a-z0-9]+)$/,
      handler: ({ req, res, match, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const tournamentId = routeParam(match);
        withTournamentErrors(() => {
          const tournament = services.mttManager.getTournamentView(
            tournamentId,
            user.id,
          );
          respondWithJson(res, tournament);
        });
      },
    },
    {
      method: "POST",
      path: /^\/api\/mtt\/([a-z0-9]+)\/register$/,
      handler: ({ req, res, match, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const tournamentId = routeParam(match);
        const tournamentState = services.mttManager.getTournament(tournamentId);
        const registrationLog = buildRegistrationLog(tournamentState, user);
        registrationLog.tournamentId = tournamentId;
        log.context.mttRegistration = registrationLog;
        withTournamentErrors(
          () => {
            const tournament = services.mttManager.registerPlayer(
              tournamentId,
              user,
            );
            registrationLog.result = "accepted";
            registrationLog.seating = getRegistrationSeating(tournament);
            respondWithJson(res, tournament);
          },
          (err) => {
            registrationLog.error = /** @type {Error} */ (err).message;
          },
        );
      },
    },
    {
      method: "POST",
      path: /^\/api\/mtt\/([a-z0-9]+)\/unregister$/,
      handler: ({ req, res, match, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const tournamentId = routeParam(match);
        withTournamentErrors(() => {
          const tournament = services.mttManager.unregisterPlayer(
            tournamentId,
            user.id,
            user.id,
          );
          respondWithJson(res, tournament);
        });
      },
    },
    {
      method: "POST",
      path: /^\/api\/mtt\/([a-z0-9]+)\/start$/,
      handler: ({ req, res, match, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const tournamentId = routeParam(match);
        withTournamentErrors(() => {
          const tournament = services.mttManager.startTournament(
            tournamentId,
            user.id,
          );
          respondWithJson(res, tournament);
          void emailMttStart(tournament, user.id, users, sendStartEmail);
        });
      },
    },
    {
      method: "GET",
      path: /^\/api\/players\/([a-z0-9]+)$/,
      handler: async ({ req, res, match, log }) => {
        getOrCreateUser(req, res, users, log);
        const playerId = routeParam(match);
        const profile = await getPlayerProfile(
          games,
          playerId,
          services.mttManager.getTournament,
        );

        if (!profile) {
          throw new HttpError(404, "Player not found");
        }

        respondWithJson(res, profile);
      },
    },
  ];
}
