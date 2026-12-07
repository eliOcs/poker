import * as z from "zod";
import * as User from "./user.js";
import * as Store from "./store.js";
import { createRateLimiter, getClientIp } from "./rate-limit.js";
import { HttpError } from "./http-error.js";
import { getSessionPlayerLogContext } from "./logger.js";
import { getUserAvatarRevision } from "./avatar.js";

/**
 * @typedef {import('./user.js').User} UserType
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./id.js').Id} Id
 * @typedef {import('http').IncomingMessage} Request
 * @typedef {import('http').ServerResponse} Response
 */

const USER_CREATION_LIMIT_MAX_ACTIONS = 10;
const USER_CREATION_BLOCK_DURATION_MS = 30 * 60 * 1000; // 30 minutes
const SESSION_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const userCreationRateLimiter = createRateLimiter({
  maxActions: USER_CREATION_LIMIT_MAX_ACTIONS,
  blockDurationMs: USER_CREATION_BLOCK_DURATION_MS,
});

/**
 * @param {Request} req
 * @param {import('./logger.js').Log} log
 */
function throwIfUserCreateRateLimited(req, log) {
  const clientIp = getClientIp(req);
  throwIfHttpRateLimited(
    () =>
      userCreationRateLimiter.check(`ip:${clientIp}`, {
        source: "user-create",
      }),
    log,
    "userCreateRateLimit",
  );
}

/**
 * @param {() => import('./rate-limit.js').RateLimitContext} check
 * @param {import('./logger.js').Log} log
 * @param {'rateLimit'|'userCreateRateLimit'} contextKey
 */
export function throwIfHttpRateLimited(check, log, contextKey) {
  try {
    log.context[contextKey] = check();
  } catch (err) {
    const { rateLimit, retryAfterSeconds } =
      /** @type {import('./rate-limit.js').RateLimitError} */ (err);
    log.context[contextKey] = rateLimit;
    throw new HttpError(429, "Too many requests", {
      headers: { "retry-after": String(retryAfterSeconds) },
    });
  }
}

/**
 * @param {Response} res
 * @param {Record<string, UserType>} users
 * @returns {UserType}
 */
function createAndPersistUser(res, users) {
  const user = User.create();
  users[user.id] = user;
  Store.saveUser(user);
  setSessionCookie(res, user.id);
  return user;
}

/**
 * @param {Response} res
 * @param {Id} userId
 */
export function setSessionCookie(res, userId) {
  const cookieDomain = process.env.DOMAIN
    ? ` Domain=${process.env.DOMAIN};`
    : "";
  const secure = process.env.APP_ORIGIN?.startsWith("https") ? " Secure;" : "";
  res.setHeader(
    "Set-Cookie",
    `phg=${userId}; Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS};${cookieDomain} HttpOnly;${secure} SameSite=Strict; Path=/`,
  );
}

/**
 * Reads the request body as JSON. An empty body reads as an empty object, so
 * a schema whose fields are all optional accepts it.
 * @param {Request} req
 * @returns {Promise<unknown>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new HttpError(400, "Invalid JSON payload"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * Reads the request body as JSON and validates it against a schema.
 * @template {z.ZodType} Schema
 * @param {Request} req
 * @param {Schema} schema
 * @returns {Promise<z.output<Schema>>}
 */
export async function parseBody(req, schema) {
  const result = schema.safeParse(await readJsonBody(req));
  if (!result.success) {
    throw new HttpError(400, z.prettifyError(result.error));
  }
  return result.data;
}

/**
 * Reads a required capture from a matched route.
 * @param {RegExpMatchArray|undefined} match - always set for a pattern route
 * @param {number} [index]
 * @returns {string}
 */
export function routeParam(match, index = 1) {
  return /** @type {string} */ (/** @type {RegExpMatchArray} */ (match)[index]);
}

/**
 * @param {string} rawCookies
 * @returns {Record<string, string>}
 */
export function parseCookies(rawCookies) {
  /** @type {Record<string, string>} */
  const cookies = {};
  for (const rawCookie of rawCookies.split("; ")) {
    const [key, value] = rawCookie.split("=");
    if (key !== undefined) cookies[key] = value ?? "";
  }
  return cookies;
}

/**
 * @param {Record<string, UserType>} users
 * @param {string} userId
 * @param {(id: string) => UserType|void} [loadUser]
 * @returns {UserType|undefined}
 */
export function findOrLoadUser(users, userId, loadUser = Store.loadUser) {
  if (!userId) return undefined;
  const existingUser = users[userId];
  if (existingUser) return existingUser;
  const loadedUser = loadUser(userId);
  if (!loadedUser) return undefined;
  users[loadedUser.id] = loadedUser;
  return loadedUser;
}

/**
 * @param {Request} req
 * @param {Response} res
 * @param {Record<string, UserType>} users
 * @param {import('./logger.js').Log} log
 * @returns {UserType}
 */
export function getOrCreateUser(req, res, users, log) {
  const cookies = parseCookies(req.headers.cookie ?? "");
  const existingUser = findOrLoadUser(users, cookies.phg ?? "");
  if (existingUser) {
    setSessionCookie(res, existingUser.id);
    Object.assign(log.context, getSessionPlayerLogContext(existingUser));
    return existingUser;
  }

  throwIfUserCreateRateLimited(req, log);
  const user = createAndPersistUser(res, users);
  Object.assign(log.context, getSessionPlayerLogContext(user));
  return user;
}

/**
 * Sends a JSON response
 * @param {Response} res
 * @param {unknown} data
 */
export function respondWithJson(res, data) {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

/**
 * Syncs user changes to all game seats where the user is seated
 * @param {UserType} user
 * @param {Map<Id, Game>} games
 * @param {(gameId: Id) => void} broadcast
 */
export function syncUserToGames(user, games, broadcast) {
  const avatarRevision = getUserAvatarRevision(user);
  for (const [gameId, game] of games) {
    let changed = false;
    for (const seat of game.seats) {
      if (!seat.empty && seat.player.id === user.id) {
        seat.player.name = user.name;
        if (avatarRevision) seat.player.avatarRevision = avatarRevision;
        else delete seat.player.avatarRevision;
        changed = true;
      }
    }
    if (changed) broadcast(gameId);
  }
}

/**
 * @param {unknown} err
 * @throws {HttpError}
 */
export function rethrowTournamentError(err) {
  const { message } = /** @type {Error} */ (err);
  if (message === "tournament not found") {
    throw new HttpError(404, message);
  }

  throw new HttpError(400, message);
}
