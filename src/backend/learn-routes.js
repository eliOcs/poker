import { parseBody } from "./http-route-utils.js";
import {
  createLearnScenario,
  evaluateLearnStrategy,
  LearnStrategy,
} from "./learn.js";

/**
 * @param {import('http').ServerResponse} res
 * @param {unknown} body
 */
function sendJson(res, body) {
  res.writeHead(200, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

/** @returns {import('./http-routes.js').Route[]} */
export function createLearnRoutes() {
  return [
    {
      method: "GET",
      path: "/api/learn/scenario",
      handler: ({ res }) => {
        sendJson(res, createLearnScenario());
      },
    },
    {
      method: "POST",
      path: "/api/learn/evaluate",
      handler: async ({ req, res }) => {
        sendJson(
          res,
          evaluateLearnStrategy(await parseBody(req, LearnStrategy)),
        );
      },
    },
  ];
}
