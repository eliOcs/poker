import { readFile } from "node:fs/promises";
import { escapeHtml } from "./escape-html.js";
import { renderPageMetaTags } from "./page-meta-tags.js";
import { respondWithHtml } from "./page-html.js";

/**
 * @typedef {{ slug: string, title: string, description: string }} HelpArticle
 */

const SITE_NAME = "Pluton Poker";

/** @type {HelpArticle[]} */
export const HELP_ARTICLES = [
  {
    slug: "host-a-home-game",
    title: "Host a home poker game online with friends",
    description:
      "Create a free Texas Hold'em table, send your friends the link and play together in the browser, with play money and no signup.",
  },
];

const HELP_INDEX = {
  title: `Help | ${SITE_NAME}`,
  description:
    "How Pluton Poker works: hosting a home game, tournaments, hand histories and more.",
};

/**
 * @param {string} pathname
 * @param {import("../shared/page-meta.js").PageMeta} meta
 * @param {string} content
 */
async function renderHelpPage(pathname, meta, content) {
  const template = await readFile("src/help/page.html", "utf8");
  return template
    .replace("<!-- page meta -->", renderPageMetaTags(pathname, meta))
    .replace("<!-- content -->", content);
}

/**
 * The help center's front page, listing every article.
 * @returns {Promise<string>}
 */
export function renderHelpIndex() {
  const articles = HELP_ARTICLES.map(
    ({ slug, title, description }) => `<li>
          <a class="text-link" href="/help/${slug}">${escapeHtml(title)}</a>
          <p>${escapeHtml(description)}</p>
        </li>`,
  ).join("\n        ");
  return renderHelpPage(
    "/help",
    HELP_INDEX,
    `<h1>Help</h1>
        <p>How Pluton Poker works, and how to make the most of it.</p>
        <ul class="help-articles">
        ${articles}
        </ul>`,
  );
}

/**
 * @param {HelpArticle} article
 * @returns {Promise<string>}
 */
export async function renderHelpArticle({ slug, title, description }) {
  const body = await readFile(`src/help/${slug}.html`, "utf8");
  return renderHelpPage(
    `/help/${slug}`,
    { title: `${title} | ${SITE_NAME}`, description },
    `<h1>${escapeHtml(title)}</h1>\n${body}`,
  );
}

/**
 * The help center: articles on how the site works, readable without
 * running the app.
 * @returns {import('./http-routes.js').Route[]}
 */
export function createHelpRoutes() {
  return [
    {
      method: "GET",
      path: "/help",
      handler: async ({ req, res }) => {
        respondWithHtml(req, res, await renderHelpIndex());
      },
    },
    ...HELP_ARTICLES.map((article) => ({
      method: /** @type {const} */ ("GET"),
      path: `/help/${article.slug}`,
      handler: async (
        /** @type {import('./http-routes.js').RouteContext} */ { req, res },
      ) => {
        respondWithHtml(req, res, await renderHelpArticle(article));
      },
    })),
  ];
}
