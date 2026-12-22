import { html } from "lit";
import { formatAmount } from "../currency.js";
import { renderShowdown } from "./article-cards.js";
import "../chips.js";

const PLAYERS = ["Ada", "Ben", "Cleo", "You"];

/**
 * The example's pots: what each player in it puts in, in cents, and how many
 * of the players, the deepest stacks last, are in it.
 * @type {{ name: string, share: number, players: number }[]}
 */
const POTS = [
  { name: "Main pot", share: 2000, players: 4 },
  { name: "Side pot 1", share: 3000, players: 3 },
  { name: "Side pot 2", share: 5000, players: 2 },
];

/** @param {number} amount */
function renderChips(amount) {
  return html`<phg-chips .amount=${amount} aria-hidden="true"></phg-chips>
    ${formatAmount(amount)}`;
}

function renderSidePots() {
  return html`<figure>
    <table class="pot-table">
      <thead>
        <tr>
          <td></td>
          ${PLAYERS.map((name) => html`<th scope="col">${name}</th>`)}
          <th scope="col">Pot</th>
        </tr>
      </thead>
      <tbody>
        ${POTS.map(
          ({ name, share, players }) =>
            html`<tr>
              <th scope="row">${name}</th>
              ${PLAYERS.map((_, index) =>
                index < PLAYERS.length - players
                  ? html`<td></td>`
                  : html`<td class="share">${renderChips(share)}</td>`,
              )}
              <td>${formatAmount(share * players)}</td>
            </tr>`,
        )}
      </tbody>
    </table>
    <figcaption>
      What each player puts in each pot. You can win only the pots you have
      chips in.
    </figcaption>
  </figure>`;
}

/** How much a player may bet or raise, going all-in, and how side pots work. */
export function renderNoLimitHoldemBetting() {
  return html`
    <p>
      In no-limit Hold'em you may bet any amount on your turn, from the smallest
      bet the rules allow up to every chip in front of you. This article
      explains both ends: how small a bet or raise can be, what happens when
      someone goes all-in, and who wins what when there are side pots. The
      examples use blinds of $1/$2.
    </p>
    <p>
      Rather learn by playing? In
      <a class="text-link" href="/learn/no-limit-betting"
        >All-in and side pots: learn no-limit betting by playing</a
      >, a coach deals you three hands: a minimum raise, an all-in and a side
      pot.
    </p>

    <h2>The smallest bet</h2>
    <p>
      A bet must be at least one big blind, on every round. At $1/$2 the
      smallest bet is $2, whether the pot holds $5 or $500.
    </p>

    <h2>The smallest raise</h2>
    <p>
      A raise must add at least as much as the last bet or raise added. Take the
      bet you are facing, add the size of the last increase, and you have the
      <strong>minimum raise</strong>:
    </p>
    <ul>
      <li>
        <strong>Before the flop:</strong> the big blind is a bet of $2, so the
        first raise is to $4 or more.
      </li>
      <li>
        <strong>Raising a bet:</strong> someone bets $5 on the flop. You must
        add at least $5 more, so you raise to $10 or more.
      </li>
      <li>
        <strong>Raising a raise:</strong> someone bets $5 and the next player
        raises to $15. That raise added $10, so yours must be to $25 or more.
      </li>
    </ul>
    <p>
      The last one catches many players out: the minimum is not double the bet.
      What counts is how much the last raise added. At Pluton Poker's tables you
      don't have to work it out: the Min button sets the smallest bet or raise.
    </p>

    <h2>Going all-in</h2>
    <p>
      Putting in all the chips in front of you is going
      <strong>all-in</strong>. You can do it whenever it is your turn, and it is
      the one bet that may break the minimums: with fewer chips than a call, a
      bet or a raise needs, you may still put in what you have.
    </p>
    <ul>
      <li>
        <strong>You can't be bet out of the hand.</strong> However much the
        others bet later, you stay in until the showdown.
      </li>
      <li>
        <strong>You make no more decisions.</strong> The others can keep betting
        between them, but you have nothing left to bet with.
      </li>
      <li>
        <strong>You only play the chips on the table.</strong> Nobody can add
        chips during a hand, and you can't lose more than your stack.
      </li>
    </ul>
    <p>
      Once at most one player still in the hand has chips left and the bets are
      matched, there is nothing more to bet. The players turn their cards over
      and the rest of the board is dealt.
    </p>

    <h2>How much an all-in can win</h2>
    <p>
      An all-in player can win from each opponent only as much as they put in
      themselves. Say you go all-in for $30 against one player with $200. They
      call $30, not $200, and you play for a pot of $60, plus any chips already
      in it.
    </p>
    <p>
      It works the other way too. If you bet $100 and the only player to call
      has $60, the other $40 was never called and goes back to you. The most
      that two players can win from each other is the smaller of their stacks,
      which players call the <strong>effective stack</strong>.
    </p>

    <h2>Side pots</h2>
    <p>
      With three or more players in the hand, one can be all-in while the others
      have more to bet. The chips are then split into pots:
    </p>
    <ul>
      <li>
        <strong>Main pot:</strong> what everyone could match, including the
        all-in player with the fewest chips. Every player still in the hand can
        win it.
      </li>
      <li>
        <strong>Side pot:</strong> what the others bet beyond that. Only the
        players who put chips in it can win it.
      </li>
    </ul>
    <p>
      Each player who is all-in for a different amount can add another side pot.
      Chips from players who fold stay in the pots, but those players can't win
      any of them.
    </p>

    <h3>An example with three pots</h3>
    <p>
      Four players put their chips in before the flop. Ada is all-in for $20 and
      Ben for $50. Cleo and you both put in $100.
    </p>
    ${renderSidePots()}
    <p>To work out the pots, start from the smallest stack:</p>
    <ol>
      <li>
        Take Ada's $20 from each of the four players: a main pot of $80 that
        anyone can win.
      </li>
      <li>
        Ben has $30 left in. Take $30 from Ben, Cleo and you: a side pot of $90
        that Ada can't win.
      </li>
      <li>
        Cleo and you have $50 left in each: a second side pot of $100, just
        between the two of you.
      </li>
    </ol>

    <h3>Who wins each pot</h3>
    <p>
      At the showdown, each pot goes to the best hand among the players in it.
    </p>
    ${renderShowdown({
      board: ["Kd", "8h", "3c", "6s", "2h"],
      players: [
        { cards: ["As", "Ad"], label: "Ada: pair of aces" },
        { cards: ["Kc", "Qs"], label: "Ben: pair of kings" },
        { cards: ["Tc", "Td"], label: "Cleo: pair of 10s" },
        { cards: ["Js", "Jh"], label: "You: pair of jacks" },
      ],
      winning: [],
      caption: "The best hand can win only the pots its player is in.",
    })}
    <ul>
      <li>
        <strong>Main pot, $80:</strong> Ada, whose aces are the best of all four
        hands.
      </li>
      <li>
        <strong>Side pot 1, $90:</strong> Ben, whose kings beat your jacks and
        Cleo's 10s.
      </li>
      <li><strong>Side pot 2, $100:</strong> you, as your jacks beat 10s.</li>
    </ul>
    <p>
      Ada had the best hand and won $80 of the $270 on the table. You had the
      third best and got your $100 back. If two hands tie for a pot, they split
      that pot only.
    </p>

    <h2>When an all-in is less than a raise</h2>
    <p>
      Someone raises to $6, and a player with only $8 goes all-in. That adds $2,
      less than the $4 the raise added, so it is not a full raise. To stay in,
      the others must match the $8. The minimum raise still goes by the last
      full raise: $4 more, to $12.
    </p>
    <p>
      A short all-in doesn't give anyone a second chance to raise. The player
      who raised to $6, and anyone who called, may only call the extra $2 or
      fold. Players who have not acted yet can still raise. If more short
      all-ins follow, a player may raise again once the bet has grown by a full
      raise since they acted.
    </p>

    <h2>No limit, pot limit and fixed limit</h2>
    <p>The limit in a game's name says how big a bet can be:</p>
    <ul>
      <li>
        <strong>No limit:</strong> up to all your chips. This is how Texas
        Hold'em is usually played, and the game Pluton Poker deals.
      </li>
      <li>
        <strong>Pot limit:</strong> up to the size of the pot, counting your
        call first. It is common in Omaha.
      </li>
      <li>
        <strong>Fixed limit:</strong> every bet and raise has a set size, and
        each round allows only a few raises.
      </li>
    </ul>

    <h2>Count your stack in big blinds</h2>
    <p>
      Whether $100 is a lot depends on the blinds, so players count stacks in
      big blinds (BB). At $1/$2, $200 is 100 BB, a usual stack for a cash game.
    </p>
    <ul>
      <li>
        <strong>With a deep stack</strong>, an all-in risks a lot to win a small
        pot. Bet a part of the pot instead.
      </li>
      <li>
        <strong>With a short stack</strong>, about 15 BB or less, a normal raise
        already commits much of your stack, so going all-in is often the best
        raise.
      </li>
    </ul>

    <h2>Practice</h2>
    <p>
      Play the three hands of
      <a class="text-link" href="/learn/no-limit-betting"
        >All-in and side pots: learn no-limit betting by playing</a
      >, then try hands against bots on the
      <a class="text-link" href="/learn">Learn</a> page. For who acts when and
      what each action does, read the
      <a class="text-link" href="/help/poker-betting-rules"
        >poker betting rules</a
      >. New to poker? Start with
      <a class="text-link" href="/help/how-to-play-texas-holdem"
        >how to play Texas Hold'em</a
      >.
    </p>
  `;
}
