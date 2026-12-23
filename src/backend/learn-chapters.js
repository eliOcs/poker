import { buildChapter } from "./learn-chapter.js";
import { HOW_A_HAND_WORKS } from "./learn-chapter-how-a-hand-works.js";
import { HAND_RANKINGS } from "./learn-chapter-hand-rankings.js";
import { BETTING_BASICS } from "./learn-chapter-betting-basics.js";
import { NO_LIMIT_BETTING } from "./learn-chapter-no-limit-betting.js";
import { HttpError } from "./http-error.js";

/** Chapters never change while the server runs, so each is played once. */
const CHAPTERS = new Map(
  [HOW_A_HAND_WORKS, HAND_RANKINGS, BETTING_BASICS, NO_LIMIT_BETTING].map(
    (script) => [script.slug, buildChapter(script)],
  ),
);

/**
 * @param {string} slug
 * @returns {import('./learn-chapter.js').Chapter}
 */
export function findChapter(slug) {
  const chapter = CHAPTERS.get(slug);
  if (!chapter) throw new HttpError(404, "No such chapter");
  return chapter;
}
