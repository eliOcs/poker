import { html } from "lit";
import {
  renderCards,
  renderHandRankings,
  renderShowdown,
} from "./article-cards.js";

/** @typedef {import("../../backend/poker/deck.js").Card} Card */

/** The board of the example hand, all five cards dealt. */
const BOARD = /** @type {Card[]} */ (["Qs", "Jd", "4c", "Th", "2s"]);

/** The board as it stands after each round that deals cards. */
function renderStreets() {
  /** @type {[name: string, firstNew: number, dealt: number][]} */
  const streets = [
    ["The flop", 0, 3],
    ["The turn", 3, 4],
    ["The river", 4, 5],
  ];
  return html`<figure>
    <div class="streets">
      ${streets.map(
        ([name, firstNew, dealt]) =>
          html`<figure>
            ${renderCards(BOARD.slice(0, dealt), {
              highlighted: BOARD.slice(firstNew, dealt),
            })}
            <figcaption>${name}</figcaption>
          </figure>`,
      )}
    </div>
    <figcaption>The board after each round, its new cards outlined.</figcaption>
  </figure>`;
}

function renderExampleShowdown() {
  const straight = /** @type {Card[]} */ (["As", "Kh", "Qs", "Jd", "Th"]);
  return renderShowdown({
    board: BOARD,
    players: [
      { cards: ["As", "Kh"], label: "You: a straight" },
      { cards: ["Qd", "Jc"], label: "Opponent: two pair" },
    ],
    winning: straight,
    caption:
      "Your ace and king make a straight with the queen, jack and 10 on the board, which beats your opponent's two pair.",
  });
}

/** The rules of a hand of No-Limit Texas Hold'em, from the deal to the showdown. */
export function renderHowToPlayTexasHoldem() {
  return html`
    <p>
      Texas Hold'em is the most played poker game in the world. Each player gets
      two cards of their own, five more are dealt face up for everyone to share,
      and the best five-card hand wins the chips in the middle: the
      <strong>pot</strong>. You can also win it without the best hand, if every
      other player gives up before the end.
    </p>
    <p>
      Rather learn by playing? In
      <a class="text-link" href="/learn/how-a-hand-works"
        >How a hand of Texas Hold'em works</a
      >, a coach plays one hand with you and explains every step at the table.
    </p>

    <h2>The button and the blinds</h2>
    <p>
      Two to nine players sit around the table. One seat holds the
      <strong>dealer button</strong>, which moves one seat clockwise after every
      hand, so everyone gets a turn at it.
    </p>
    <p>
      Before any card is dealt, the two players to the left of the button put in
      forced bets called the <strong>blinds</strong>: the
      <strong>small blind</strong>, then the <strong>big blind</strong>, which
      is usually twice as much. The blinds give everyone something to play for,
      and the stakes of a game are named after them: at $1/$2 the small blind is
      $1 and the big blind $2. With only two players, the button posts the small
      blind and the other player the big blind.
    </p>

    <h2>Your two cards</h2>
    <p>
      Every player is dealt two cards face down, their
      <strong>hole cards</strong>. Only you see yours, and only you can use
      them.
    </p>
    <figure>
      ${renderCards(["As", "Kh"])}
      <figcaption>
        Hole cards: the ace of spades and the king of hearts.
      </figcaption>
    </figure>

    <h2>Your options on your turn</h2>
    <p>Players act one at a time, clockwise. When it is your turn, you can:</p>
    <ul>
      <li>
        <strong>Fold:</strong> give up your cards and any chips you put in.
      </li>
      <li>
        <strong>Check:</strong> stay in without adding chips, when nobody has
        bet in this round.
      </li>
      <li>
        <strong>Bet:</strong> put in chips when nobody has yet, which the others
        must match to stay in.
      </li>
      <li><strong>Call:</strong> match the bet in front of you.</li>
      <li>
        <strong>Raise:</strong> put in more than the bet in front of you, so
        everyone else must match the new amount.
      </li>
    </ul>
    <p>
      A round of betting ends once everyone still in the hand has put in the
      same amount, or checked. The
      <a class="text-link" href="/help/poker-betting-rules"
        >poker betting rules</a
      >
      cover the positions, who acts when, and the big blind's option.
    </p>

    <h2>Four rounds of betting</h2>
    <ol>
      <li>
        <strong>Preflop.</strong> After the hole cards are dealt, the player to
        the left of the big blind acts first. The blinds count as bets, so to
        stay in you must at least call the big blind.
      </li>
      <li>
        <strong>The flop.</strong> Three cards are dealt face up in the middle
        of the table. These are <strong>community cards</strong>, shared by
        every player.
      </li>
      <li><strong>The turn.</strong> A fourth community card.</li>
      <li><strong>The river.</strong> The fifth and last community card.</li>
    </ol>
    ${renderStreets()}
    <p>
      Each new card brings a new round of betting. From the flop on, the first
      player still in the hand to the left of the button acts first.
    </p>

    <h2>The showdown</h2>
    <p>
      If two or more players are left after the river's betting, they turn their
      cards over. Each makes the best five-card hand out of seven: their two
      hole cards and the five on the board, using both, one or none of their own
      cards. The best hand wins the pot, and equal hands split it.
    </p>
    ${renderExampleShowdown()}
    <p>
      If everyone else folds at any point, the last player left wins the pot at
      once, and nobody has to show their cards.
    </p>

    <h2>Which hands win</h2>
    <p>From the strongest hand to the weakest:</p>
    ${renderHandRankings()}
    <p>
      Between two hands of the same kind, the higher cards win. Suits never
      break a tie. Kickers, ties and split pots are explained in
      <a class="text-link" href="/help/poker-hand-rankings"
        >poker hand rankings</a
      >.
    </p>

    <h2>No limit</h2>
    <p>
      In No-Limit Hold'em, the game Pluton Poker deals, you may bet any amount
      up to all the chips in front of you. Putting them all in is going
      <strong>all-in</strong>. A bet must be at least one big blind, and a raise
      must add at least as much as the bet or raise before it. When someone is
      all-in and the others keep betting, there are side pots: see the
      <a class="text-link" href="/help/no-limit-holdem-betting"
        >no-limit betting rules</a
      >.
    </p>

    <h2>Start playing</h2>
    <p>
      Play your first hand with a coach in
      <a class="text-link" href="/learn/how-a-hand-works"
        >How a hand of Texas Hold'em works</a
      >, then practice with the preflop trainer and against bots on the
      <a class="text-link" href="/learn">Learn</a> page. When you are ready,
      <a class="text-link" href="/help/host-a-home-game">host a home game</a>
      and invite your friends.
    </p>
  `;
}
