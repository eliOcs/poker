import http from "node:http";
import { once } from "node:events";
import { handleRequest } from "../../src/backend/http-routes.js";
import { handleRequestError } from "../../src/backend/http-error.js";
import { createLog, emitLog } from "../../src/backend/logger.js";

/**
 * @typedef {{ method?: string, userId?: string }
 *   & ({ body?: unknown, text?: undefined } | { body?: undefined, text: string })} RouteRequest
 *   userId is sent as the session cookie, body as JSON, text as it is.
 */

/**
 * Serves routes on a free local port, answering errors and logging requests
 * as the server does.
 * @param {import("../../src/backend/http-routes.js").Route[]} routes
 * @param {{ users?: Record<string, import("../../src/backend/user.js").User>, games?: Map<string, import("../../src/backend/poker/game.js").Game> }} [context]
 */
export async function serveRoutes(
  routes,
  { users = {}, games = new Map() } = {},
) {
  /** @type {import("../../src/backend/logger.js").Log[]} */
  const logs = [];
  const server = http.createServer(async (req, res) => {
    const log = createLog("http_request");
    logs.push(log);
    try {
      await handleRequest(req, res, routes, {
        users,
        games,
        broadcast: () => {},
        log,
      });
    } catch (error) {
      handleRequestError(res, log, error);
    } finally {
      emitLog(log);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (
    server.address()
  );

  return {
    /** The log of every request served, oldest first. */
    logs,
    /**
     * @param {string} path
     * @param {RouteRequest} [request]
     */
    request(path, { method = "GET", userId, body, text } = {}) {
      /** @type {Record<string, string>} */
      const headers = {};
      if (userId) headers.cookie = `phg=${userId}`;
      const sent = body === undefined ? text : JSON.stringify(body);
      if (sent !== undefined) headers["content-type"] = "application/json";
      return fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers,
        ...(sent === undefined ? {} : { body: sent }),
      });
    },
    async close() {
      server.close();
      await once(server, "close");
    },
  };
}
