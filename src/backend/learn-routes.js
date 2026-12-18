import { parseBody, routeParam } from "./http-route-utils.js";
import { answerStep, getStepView, StepAnswer } from "./learn-chapter.js";
import { findChapter } from "./learn-chapters.js";
import {
  createLearnScenario,
  evaluateLearnStrategy,
  LearnStrategy,
} from "./learn.js";

const CHAPTER_STEP = /^\/api\/learn\/chapters\/([a-z-]+)\/steps\/(\d+)$/;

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
    {
      method: "GET",
      path: CHAPTER_STEP,
      handler: ({ res, match }) => {
        sendJson(
          res,
          getStepView(
            findChapter(routeParam(match, 1)),
            Number(routeParam(match, 2)),
          ),
        );
      },
    },
    {
      method: "POST",
      path: CHAPTER_STEP,
      handler: async ({ req, res, match }) => {
        sendJson(
          res,
          answerStep(
            findChapter(routeParam(match, 1)),
            Number(routeParam(match, 2)),
            await parseBody(req, StepAnswer),
          ),
        );
      },
    },
  ];
}
