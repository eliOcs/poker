/**
 * The interactive chapters that teach the basics: what the server needs to
 * title their pages, and the app to route to them. Their scripts live with
 * the server.
 * @typedef {{ slug: string, title: string, description: string }} LearnChapter
 */

/** @type {LearnChapter[]} */
export const LEARN_CHAPTERS = [
  {
    slug: "how-a-hand-works",
    title: "How a hand of Texas Hold'em works",
    description:
      "Learn to play Texas Hold'em by playing: a coach walks you through one hand, from your first two cards over the flop, turn and river to the showdown. Free, no signup.",
  },
  {
    slug: "hand-rankings",
    title: "Poker hand rankings: learn which hand wins by playing",
    description:
      "Learn the poker hand rankings at the table: a coach deals three showdowns to show which hand beats which, how a kicker breaks a tie, and when the pot is split. Free, no signup.",
  },
  {
    slug: "betting-basics",
    title: "Poker blinds, positions and actions: learn by playing",
    description:
      "Learn who posts the blinds, how the dealer button moves, who acts first before and after the flop, and when to fold, check, call, bet or raise, at the table with a coach. Free, no signup.",
  },
  {
    slug: "no-limit-betting",
    title: "The minimum raise and all-in: learn no-limit betting by playing",
    description:
      "Learn no-limit Hold'em betting at the table with a coach: the smallest bet you can make, how much a raise must add, and going all-in with a short stack. Free, no signup.",
  },
];

/** @param {LearnChapter} chapter */
export function getLearnChapterPath(chapter) {
  return `/learn/${chapter.slug}`;
}

/**
 * @param {string} path
 * @returns {LearnChapter | undefined}
 */
export function findLearnChapter(path) {
  return LEARN_CHAPTERS.find(
    (chapter) => getLearnChapterPath(chapter) === path,
  );
}
