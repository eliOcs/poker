import http from "node:http";
import { once } from "node:events";
import { handleRequest } from "../../src/backend/http-routes.js";
import { handleRequestError } from "../../src/backend/http-error.js";
import { createLog } from "../../src/backend/logger.js";

/**
 * @typedef {object} RouteRequest
 * @property {string} [method]
 * @property {string} [userId] - sent as the session cookie
 * @property {unknown} [body] - sent as JSON
 */

/**
 * Serves routes on a free local port, answering errors as the server does.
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
    request(path, { method = "GET", userId, body } = {}) {
      /** @type {Record<string, string>} */
      const headers = {};
      if (userId) headers.cookie = `phg=${userId}`;
      if (body !== undefined) headers["content-type"] = "application/json";
      return fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    },
    async close() {
      server.close();
      await once(server, "close");
    },
  };
}
