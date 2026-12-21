import { html, LitElement } from "lit";
import { ICONS } from "./icons.js";

/** @typedef {import('../backend/learn-routes.js').LearnProgress} LearnProgress */

/** @type {{ href: string, chapter?: string, icon: unknown, title: string, text: string, action: string }[]} */
const MODES = [
  {
    href: "/learn/how-a-hand-works",
    chapter: "how-a-hand-works",
    icon: ICONS.play,
    title: "How a hand works",
    text: "New to poker? Play one hand with a coach who explains every step, from your first two cards to the showdown.",
    action: "Start the basics",
  },
  {
    href: "/learn/hand-rankings",
    chapter: "hand-rankings",
    icon: ICONS.cards,
    title: "Hand rankings",
    text: "Which hand wins? Play three showdowns with the coach to learn the order of hands, kickers and split pots.",
    action: "Learn the rankings",
  },
  {
    href: "/learn/betting-basics",
    chapter: "betting-basics",
    icon: ICONS.dealerButton,
    title: "Blinds and positions",
    text: "Who posts the blinds, and who acts first? Play hands with the coach as the button goes round the table.",
    action: "Take your seat",
  },
  {
    href: "/learn/no-limit-betting",
    chapter: "no-limit-betting",
    icon: ICONS.chips,
    title: "No-limit betting",
    text: "How small can a raise be, and who wins what when someone is all-in? Play three hands with the coach.",
    action: "Place your bets",
  },
  {
    href: "/learn/preflop",
    icon: ICONS.learn,
    title: "Preflop trainer",
    text: "Decide how to play a hand before the flop, then compare your mix and sizing with the reference charts.",
    action: "Start training",
  },
  {
    href: "/learn/bots",
    icon: ICONS.bot,
    title: "Play vs bots",
    text: "Play full hands at a private six-handed table against five bots. There is no clock, so take your time.",
    action: "Take a seat",
  },
];

/**
 * The Learn section's start page: one card per training mode, in the order
 * to take them, marking the chapters the player finished and the next stage.
 */
class LearnModes extends LitElement {
  static properties = { finished: { state: true } };

  constructor() {
    super();
    /** @type {string[] | undefined} Until the server answers, nothing is marked */
    this.finished = undefined;
  }

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    void this.loadProgress();
  }

  async loadProgress() {
    const response = await fetch("/api/learn/progress").catch(() =>
      Response.error(),
    );
    if (!response.ok) return;
    this.finished = /** @type {LearnProgress} */ (
      await response.json()
    ).finished;
  }

  /** @param {(typeof MODES)[number]} mode */
  isFinished({ chapter }) {
    return chapter !== undefined && Boolean(this.finished?.includes(chapter));
  }

  /** @param {(typeof MODES)[number]} mode */
  renderIcon(mode) {
    return this.isFinished(mode)
      ? html`<span class="finished" role="img" aria-label="Finished"
          >${ICONS.check}</span
        >`
      : mode.icon;
  }

  /**
   * @param {(typeof MODES)[number]} mode
   * @param {(typeof MODES)[number] | undefined} next
   */
  renderMode(mode, next) {
    const isNext = mode === next;
    return html`<article class=${isNext ? "mode next" : "mode"}>
      <h2>${this.renderIcon(mode)} ${mode.title}</h2>
      <p>${mode.text}</p>
      <a class=${isNext ? "button button--primary" : "button"} href=${mode.href}
        >${mode.action}</a
      >
    </article>`;
  }

  render() {
    const next = this.finished && MODES.find((mode) => !this.isFinished(mode));
    return html`<div class="main">
      <div class="content">
        <section class="panel">
          <div class="eyebrow">Learn</div>
          <h1>Training modes</h1>
          <p class="intro">
            Start with the basics, then practice. Free, with no account needed.
          </p>
          <div class="modes">
            ${MODES.map((mode) => this.renderMode(mode, next))}
          </div>
        </section>
      </div>
    </div>`;
  }
}

customElements.define("phg-learn-modes", LearnModes);
