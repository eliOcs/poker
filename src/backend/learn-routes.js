import { getOrCreateUser, parseBody, routeParam } from "./http-route-utils.js";
import {
  answerStep,
  getStepView,
  StepAnswer,
} from "./learn-chapter-answers.js";
import { findChapter } from "./learn-chapters.js";
import {
  createLearnScenario,
  evaluateLearnStrategy,
  LearnStrategy,
} from "./learn.js";
import * as Store from "./store.js";

/** @typedef {{ finished: string[] }} LearnProgress The chapters a player finished, by slug */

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
      handler: async ({ req, res, match, users, log }) => {
        const chapter = findChapter(routeParam(match, 1));
        const result = answerStep(
          chapter,
          Number(routeParam(match, 2)),
          await parseBody(req, StepAnswer),
        );
        if ("finished" in result) {
          const { id } = getOrCreateUser(req, res, users, log);
          Store.recordChapterFinished(
            id,
            chapter.slug,
            new Date().toISOString(),
          );
        }
        sendJson(res, result);
      },
    },
    {
      method: "GET",
      path: "/api/learn/progress",
      handler: ({ req, res, users, log }) => {
        const { id } = getOrCreateUser(req, res, users, log);
        sendJson(
          res,
          /** @satisfies {LearnProgress} */ ({
            finished: Store.listFinishedChapters(id),
          }),
        );
      },
    },
  ];
}
