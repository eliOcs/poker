import { HttpError } from "./http-error.js";
import { setSessionCookie } from "./http-route-utils.js";
import * as Store from "./store.js";
import { sendSignInEmail as sendEmail } from "./email.js";
import { rewritePlayerIdInHandHistory } from "./poker/hand-history/io.js";
import { bringBackGame } from "./upgrade-game-resolver.js";
import { resaveGame } from "./poker/saved-game.js";
import * as Seat from "./poker/seat.js";
import {
  buildEmailSignInUrl,
  consumeEmailSignInToken,
  findEmailSignInToken,
  createEmailSignInToken,
  getAppOrigin,
  getEmailSignInExpiry,
  isValidEmail,
  normalizeEmail,
  normalizeReturnPath,
  saveEmailSignInToken,
} from "./sign-in.js";
import { DEFAULT_SETTINGS } from "./user.js";
import { whyNoOneCanLeave } from "./poker/actions.js";

/**
 * @typedef {import('./id.js').Id} Id
 */

const LEAVE_THEN_RETRY =
  "Your account already sits at a table where you sit as a guest. Leave that seat, then open the link again.";
const RETRY_WHEN_OVER =
  "Your account already plays at a table where you play as a guest. Sign in again once that game is over.";

/** @param {import('./poker/game.js').Game} game */
function isFinishedTournament(game) {
  return game.tournament?.winner !== undefined;
}

/**
 * @param {Map<Id, import('./poker/game.js').Game>} games
 * @param {{ userId: Id, email: string, returnPath: string }} signIn
 */
function refuseGuestSeatedBesideAccount(games, signIn) {
  const account = Store.loadUserByEmail(signIn.email);
  if (!account || account.id === signIn.userId) return;
  /** @param {import('./poker/game.js').Game} game @param {Id} id */
  const seats = (game, id) =>
    game.seats.some((seat) => !seat.empty && seat.player.id === id);
  for (const game of games.values()) {
    if (isFinishedTournament(game)) continue;
    if (!seats(game, signIn.userId) || !seats(game, account.id)) continue;
    const error =
      whyNoOneCanLeave(game) === undefined ? LEAVE_THEN_RETRY : RETRY_WHEN_OVER;
    throw new HttpError(409, error, {
      body: { error, status: 409, returnPath: signIn.returnPath },
    });
  }
}

/**
 * Brings the guest's tables that left memory back into it, so that its
 * seats there are checked and moved like any other. A running MTT is not
 * restored, so its tables stay out.
 * @param {Map<Id, import('./poker/game.js').Game>} games
 * @param {Id} guestUserId
 */
function bringBackGuestTables(games, guestUserId) {
  for (const { tableId, tournamentId } of Store.listPlayerTables(guestUserId)) {
    if (tournamentId === undefined) bringBackGame(games, tableId);
  }
}

/**
 * @param {Map<Id, import('./poker/game.js').Game>} games
 * @param {Id} guestUserId
 * @param {import('./user.js').User} targetUser
 * @returns {Set<Id>}
 */
function migrateGuestSeatsToRegisteredUser(games, guestUserId, targetUser) {
  /** @type {Set<Id>} */
  const changedGameIds = new Set();
  for (const [gameId, game] of games) {
    if (
      isFinishedTournament(game) &&
      game.seats.some((seat) => !seat.empty && seat.player.id === targetUser.id)
    ) {
      continue;
    }
    if (moveGuestSeats(game, guestUserId, targetUser)) {
      resaveGame(game, (saved) => {
        moveSavedGuestSeats(saved, guestUserId, targetUser);
      });
      changedGameIds.add(gameId);
    }
  }

  return changedGameIds;
}

/**
 * A save from before the hand in play can still seat the account at a table
 * it has left since, as sign-in is refused where the table in memory seats
 * both. That seat is gone, so it leaves the save too.
 * @param {import('./poker/game.js').Game} saved
 * @param {Id} guestUserId
 * @param {import('./user.js').User} targetUser
 */
function moveSavedGuestSeats(saved, guestUserId, targetUser) {
  saved.seats = saved.seats.map((seat) =>
    !seat.empty && seat.player.id === targetUser.id ? Seat.empty() : seat,
  );
  moveGuestSeats(saved, guestUserId, targetUser);
}

/**
 * @param {import('./poker/game.js').Game} game
 * @param {Id} guestUserId
 * @param {import('./user.js').User} targetUser
 * @returns {boolean} whether the guest had a seat
 */
function moveGuestSeats(game, guestUserId, targetUser) {
  let moved = false;
  for (const seat of game.seats) {
    if (!seat.empty && seat.player.id === guestUserId) {
      seat.player.id = targetUser.id;
      seat.player.name = targetUser.name;
      moved = true;
    }
  }
  return moved;
}

/**
 * @param {Map<import('ws').WebSocket, { user: import('./user.js').User, gameId?: Id, tournamentId?: Id }>} clientConnections
 * @param {Id} guestUserId
 * @param {import('./user.js').User} targetUser
 * @param {Set<Id>} changedGameIds
 */
function migrateGuestConnectionsToRegisteredUser(
  clientConnections,
  guestUserId,
  targetUser,
  changedGameIds,
) {
  for (const [, connection] of clientConnections) {
    if (connection.user.id === guestUserId) {
      connection.user = targetUser;
      if (connection.gameId) {
        changedGameIds.add(connection.gameId);
      }
    }
  }
}

/**
 * @param {Map<Id, import('./poker/game.js').Game>} games
 * @param {Map<import('ws').WebSocket, { user: import('./user.js').User, gameId?: Id, tournamentId?: Id }>} clientConnections
 * @param {(gameId: Id) => void} broadcast
 * @param {Id} guestUserId
 * @param {import('./user.js').User} targetUser
 */
function migrateGuestSessionToRegisteredUser(
  games,
  clientConnections,
  broadcast,
  guestUserId,
  targetUser,
) {
  const changedGameIds = migrateGuestSeatsToRegisteredUser(
    games,
    guestUserId,
    targetUser,
  );
  migrateGuestConnectionsToRegisteredUser(
    clientConnections,
    guestUserId,
    targetUser,
    changedGameIds,
  );

  for (const gameId of changedGameIds) {
    broadcast(gameId);
  }
}

/**
 * @param {import('./logger.js').Log} log
 * @param {{ kind: string, provider?: string, toEmail: string, sinkFileName?: string }} delivery
 */
function setEmailDeliveryLogContext(log, delivery) {
  log.context.email = delivery;
}

/**
 * @param {import('./user.js').User|void} storedGuestUser
 * @param {Record<string, import('./user.js').User>} users
 * @param {Id} userId
 * @returns {import('./user.js').User|void}
 */
function resolveGuestUser(storedGuestUser, users, userId) {
  if (storedGuestUser) return storedGuestUser;
  return users[userId];
}

/**
 * @param {Record<string, any>} users
 * @param {Map<Id, import('./poker/game.js').Game>} games
 * @param {Map<import('ws').WebSocket, { user: import('./user.js').User, gameId?: Id, tournamentId?: Id }>} clientConnections
 * @param {(gameId: Id) => void} broadcast
 * @param {import('./http-routes.js').Response} res
 * @param {{ userId: Id, email: string, returnPath: string }} signIn
 * @returns {string}
 */
function completeSignIn(
  users,
  games,
  clientConnections,
  broadcast,
  res,
  signIn,
) {
  const storedGuestUser = Store.loadUser(signIn.userId);
  const guestUser = resolveGuestUser(storedGuestUser, users, signIn.userId);
  const existingUser = Store.loadUserByEmail(signIn.email);

  if (existingUser && existingUser.id !== signIn.userId) {
    const mergedUser = {
      ...existingUser,
      email: signIn.email,
      name: existingUser.name ?? guestUser?.name,
    };
    Store.saveUser(mergedUser);
    users[mergedUser.id] = mergedUser;

    const guestTableIds = Store.listPlayerTables(signIn.userId).map(
      (link) => link.tableId,
    );
    for (const tableId of guestTableIds) {
      rewritePlayerIdInHandHistory(tableId, signIn.userId, mergedUser.id);
    }
    Store.migratePlayerData(signIn.userId, mergedUser.id);
    migrateGuestSessionToRegisteredUser(
      games,
      clientConnections,
      broadcast,
      signIn.userId,
      mergedUser,
    );
    delete users[signIn.userId];
    Store.deleteUser(signIn.userId);

    setSessionCookie(res, mergedUser.id);
    return signIn.returnPath;
  }

  const resolvedUser = guestUser
    ? {
        ...guestUser,
        email: signIn.email,
      }
    : {
        id: signIn.userId,
        name: undefined,
        email: signIn.email,
        settings: { ...DEFAULT_SETTINGS },
      };
  Store.saveUser(resolvedUser);
  users[resolvedUser.id] = resolvedUser;

  setSessionCookie(res, resolvedUser.id);
  return signIn.returnPath;
}

/**
 * @param {{
 *   sendSignInEmail?: typeof sendEmail,
 *   clientConnections?: Map<import('ws').WebSocket, { user: import('./user.js').User, gameId?: Id, tournamentId?: Id }>
 * }} [services]
 */
export function createSignInRoutes(services = {}) {
  const sendSignInEmail = services.sendSignInEmail ?? sendEmail;
  const clientConnections = services.clientConnections ?? new Map();

  return [
    {
      method: "POST",
      path: "/api/sign-in-links",
      handler: async ({ req, res, users, getOrCreateUser, parseBody, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const data = await parseBody(req);
        const email =
          data &&
          typeof data === "object" &&
          "email" in data &&
          typeof data.email === "string"
            ? normalizeEmail(data.email)
            : "";
        const returnPath =
          data && typeof data === "object" && "returnPath" in data
            ? normalizeReturnPath(data.returnPath)
            : "/";

        if (!email || !isValidEmail(email)) {
          throw new HttpError(400, "Valid email is required");
        }

        const token = createEmailSignInToken();
        const { expiresAt, expiresInMinutes } = getEmailSignInExpiry();
        const appOrigin = getAppOrigin();

        saveEmailSignInToken({
          token,
          userId: user.id,
          email,
          expiresAt,
          returnPath,
        });

        const delivery = await sendSignInEmail({
          toEmail: email,
          appOrigin,
          signInUrl: buildEmailSignInUrl(appOrigin, token),
          expiresInMinutes,
        });
        setEmailDeliveryLogContext(log, delivery);

        res.writeHead(204);
        res.end();
      },
    },
    {
      method: "POST",
      path: "/api/sign-in-links/verify",
      handler: async ({ req, res, users, games, broadcast, parseBody }) => {
        const data = await parseBody(req);
        const token =
          data &&
          typeof data === "object" &&
          "token" in data &&
          typeof data.token === "string"
            ? data.token
            : "";

        const pending = findEmailSignInToken(token);
        if (pending) {
          bringBackGuestTables(games, pending.userId);
          refuseGuestSeatedBesideAccount(games, pending);
        }
        const signIn = consumeEmailSignInToken(token);
        if (!signIn) {
          throw new HttpError(400, "Invalid or expired sign-in link");
        }

        const returnPath = completeSignIn(
          users,
          games,
          clientConnections,
          broadcast,
          res,
          signIn,
        );
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ returnPath }));
      },
    },
  ];
}
