import { html, LitElement } from "lit";
import { HELP_ARTICLES, getHelpArticlePath } from "../shared/help-articles.js";
import { renderHostAHomeGame } from "./help/host-a-home-game.js";
import { renderHowToPlayTexasHoldem } from "./help/how-to-play-texas-holdem.js";
import { renderPokerHandRankings } from "./help/poker-hand-rankings.js";
import { renderPokerBettingRules } from "./help/poker-betting-rules.js";
import { renderNoLimitHoldemBetting } from "./help/no-limit-holdem-betting.js";

/**
 * @typedef {import("../shared/help-articles.js").HelpArticle} HelpArticle
 */

/** @type {Record<string, () => import("lit").TemplateResult>} */
const ARTICLE_CONTENT = {
  "how-to-play-texas-holdem": renderHowToPlayTexasHoldem,
  "poker-hand-rankings": renderPokerHandRankings,
  "poker-betting-rules": renderPokerBettingRules,
  "no-limit-holdem-betting": renderNoLimitHoldemBetting,
  "host-a-home-game": renderHostAHomeGame,
};

/**
 * The help center: how the site works, one article at a time.
 */
class Help extends LitElement {
  static get properties() {
    return { article: { attribute: false } };
  }

  constructor() {
    super();
    /** @type {HelpArticle | undefined} */
    this.article = undefined;
  }

  createRenderRoot() {
    return this;
  }

  render() {
    return html`
      <main class="main">
        <article class="static-article">
          ${this.article ? renderArticle(this.article) : renderIndex()}
        </article>
      </main>
    `;
  }
}

function renderIndex() {
  return html`
    <h1>Help</h1>
    <p>How Pluton Poker works, and how to make the most of it.</p>
    <ul class="help-articles">
      ${HELP_ARTICLES.map(
        (article) => html`
          <li>
            <a class="text-link" href=${getHelpArticlePath(article)}
              >${article.title}</a
            >
            <p>${article.description}</p>
          </li>
        `,
      )}
    </ul>
  `;
}

/** @param {HelpArticle} article */
function renderArticle(article) {
  // Every listed article has its content.
  const content = /** @type {() => import("lit").TemplateResult} */ (
    ARTICLE_CONTENT[article.slug]
  );
  return html`<h1>${article.title}</h1>
    ${content()}`;
}

customElements.define("phg-help", Help);
