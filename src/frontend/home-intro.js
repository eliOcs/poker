import { html } from "lit";

/**
 * Tells first-time visitors, and search engines, what the site is for.
 * @returns {import("lit").TemplateResult}
 */
export function renderHomeIntro() {
  return html`
    <article class="static-article home-intro">
      <h1>Texas Hold'em with your friends, wherever they are</h1>
      <p>
        Pluton Poker is a free online poker room for home games. Create a
        private table, send the link to your friends and play together in real
        time, in the browser on a computer or a phone. There is nothing to
        download and no account to create.
      </p>

      <h2>Everything your home game needs</h2>
      <ul>
        <li>
          <strong>Cash games</strong> at the stakes you choose, heads-up, 6-max
          or full ring.
        </li>
        <li>
          <strong>Sit & Go</strong> tournaments that start as soon as your table
          is ready.
        </li>
        <li>
          <a class="text-link" href="/mtt">Multi-table tournaments</a>
          with blind levels, late registration, rebuys and table balancing, for
          leagues and big poker nights.
        </li>
        <li>
          <strong>Hand histories and replays</strong> of every hand, to settle
          the debates after the game.
        </li>
        <li>
          <strong>Pixel-art avatars</strong>
          you design yourself.
        </li>
        <li>
          <a class="text-link" href="/learn/preflop">A preflop trainer</a>
          and bots to practice against between games.
        </li>
      </ul>

      <h2>Play money only</h2>
      <p>
        Pluton Poker never touches real money: no deposits, no withdrawals, no
        prizes and no rake. Chips are for bragging rights, so friends can share
        a table wherever they live, without casino accounts.
        <a class="text-link" href="/about">Why Pluton Poker exists</a>.
      </p>
    </article>
  `;
}
