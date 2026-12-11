/**
 * The help center's articles: what the server needs to title their pages,
 * and the app to route to them. Their text lives with the app's pages.
 * @typedef {{ slug: string, title: string, description: string }} HelpArticle
 */

export const HELP_PATH = "/help";

/** @type {HelpArticle[]} */
export const HELP_ARTICLES = [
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
