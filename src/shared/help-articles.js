/**
 * The help center's articles: what the server needs to title their pages,
 * and the app to route to them. Their text lives with the app's pages.
 * @typedef {{ slug: string, title: string, description: string }} HelpArticle
 */

export const HELP_PATH = "/help";

/** @type {HelpArticle[]} */
export const HELP_ARTICLES = [
  {
    slug: "how-to-play-texas-holdem",
    title: "How to play Texas Hold'em: the rules for beginners",
    description:
      "The rules of Texas Hold'em step by step: the blinds, your two hole cards, the four betting rounds, the flop, turn and river, the showdown and which hands win.",
  },
  {
    slug: "poker-hand-rankings",
    title: "Poker hand rankings, from royal flush to high card",
    description:
      "All ten poker hands from best to worst, with pictures: royal flush, straight flush, four of a kind, full house, flush, straight, three of a kind, two pair, one pair and high card. Plus kickers, ties and split pots.",
  },
  {
    slug: "poker-betting-rules",
    title: "Poker betting rules: blinds, positions and the order of play",
    description:
      "How betting works in Texas Hold'em: the small and big blinds, the dealer button and the positions at the table, who acts first before and after the flop, and when you can fold, check, call, bet or raise.",
  },
  {
    slug: "no-limit-holdem-betting",
    title: "No-limit Hold'em betting rules: min raise, all-in and side pots",
    description:
      "How much you can bet in no-limit Texas Hold'em: the smallest bet and raise, what happens when a player goes all-in, and how the main pot and side pots work, with an example of who wins each one.",
  },
  {
    slug: "host-a-home-game",
    title: "Host a home poker game online with friends",
    description:
      "Create a free Texas Hold'em table, send your friends the link and play together in the browser, with play money and no signup.",
  },
];

/** @param {HelpArticle} article */
export function getHelpArticlePath(article) {
  return `${HELP_PATH}/${article.slug}`;
}

/**
 * @param {string} path
 * @returns {HelpArticle | undefined}
 */
export function findHelpArticle(path) {
  return HELP_ARTICLES.find((article) => getHelpArticlePath(article) === path);
}
