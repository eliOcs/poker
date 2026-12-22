import { html } from "lit";
import { renderHandRankings, renderShowdown } from "./article-cards.js";

/** @typedef {import("../../backend/poker/deck.js").Card} Card */

/**
 * How often seven cards, two hole cards and a full board, make each kind of
 * hand: the exact share of all 133,784,560 seven-card deals.
 * @type {[name: string, percent: string, odds: string][]}
 */
const FREQUENCIES = [
  ["Royal flush", "0.003%", "about 1 in 31,000"],
  ["Straight flush", "0.03%", "about 1 in 3,600"],
  ["Four of a kind", "0.17%", "about 1 in 600"],
  ["Full house", "2.6%", "about 1 in 38"],
  ["Flush", "3.0%", "about 1 in 33"],
  ["Straight", "4.6%", "about 1 in 22"],
  ["Three of a kind", "4.8%", "about 1 in 21"],
  ["Two pair", "23.5%", "about 1 in 4"],
  ["One pair", "43.8%", "almost every other hand"],
  ["High card", "17.4%", "about 1 in 6"],
];

function renderSevenCards() {
  return renderShowdown({
    board: ["Kh", "7h", "8c", "2h", "Td"],
    players: [
      { cards: ["Ah", "4h"], label: "You: a flush" },
      { cards: ["Js", "9c"], label: "Opponent: a straight" },
    ],
    winning: /** @type {Card[]} */ (["Ah", "4h", "Kh", "7h", "2h"]),
    caption:
      "Your two hearts and the board's three make a flush. Your opponent's jack and 9 make a straight, 7 to jack. A flush ranks higher, so you win.",
  });
}

function renderKicker() {
  return renderShowdown({
    board: ["Kc", "7d", "4s", "2h", "8c"],
    players: [
      { cards: ["Ks", "Qd"], label: "You: a pair of kings" },
      { cards: ["Kd", "9c"], label: "Opponent: a pair of kings" },
    ],
    winning: /** @type {Card[]} */ (["Ks", "Kc", "Qd", "8c", "7d"]),
    caption:
      "Both players pair the board's king. Your queen beats the 9, so your kicker wins the pot.",
  });
}

function renderSplitPot() {
  const board = /** @type {Card[]} */ (["5s", "6d", "7c", "8h", "9s"]);
  return renderShowdown({
    board,
    players: [
      { cards: ["Qc", "2d"], label: "You: a straight" },
      { cards: ["Jd", "3c"], label: "Opponent: a straight" },
    ],
    winning: board,
    caption:
      "The board is a straight, 5 to 9. Neither player holds a 10 to make a higher one, so both play the board and split the pot.",
  });
}

function renderFrequencies() {
  return html`<ul>
    ${FREQUENCIES.map(
      ([name, percent, odds]) =>
        html`<li><strong>${name}:</strong> ${percent}, ${odds}</li>`,
    )}
  </ul>`;
}

/** Every poker hand from best to worst, and how ties between them break. */
export function renderPokerHandRankings() {
  return html`
    <p>
      A poker hand is always five cards. At the showdown, the player with the
      best five-card hand wins the pot. There are ten kinds of hand, and a hand
      of a higher kind beats any hand of a lower kind, whatever its cards.
    </p>
    <p>
      Rather learn by playing? In
      <a class="text-link" href="/learn/hand-rankings"
        >Poker hand rankings: learn which hand wins by playing</a
      >, a coach deals you three showdowns at the table and asks you who wins.
    </p>

    <h2>The ten hands, strongest first</h2>
    ${renderHandRankings()}
    <p>
      Faded cards are <strong>kickers</strong>: they are not part of the hand,
      but they still count when two hands of the same kind meet.
    </p>

    <h2>Your best five of seven cards</h2>
    <p>
      In Texas Hold'em you choose from seven cards: your two
      <strong>hole cards</strong> and the five on the board. Your hand is the
      best five of them, and the other two do not count. You can use both of
      your cards, one of them or none.
    </p>
    ${renderSevenCards()}

    <h2>When both hands are the same kind</h2>
    <p>
      Compare the cards that make the hand first, highest first. If they are
      equal, compare the kickers, again highest first.
    </p>
    <ul>
      <li>
        <strong>Straight and straight flush:</strong> the higher top card wins.
        A, 2, 3, 4, 5 is the lowest straight, as the ace counts as a 1 there.
      </li>
      <li>
        <strong>Four of a kind:</strong> the higher four, then the kicker.
      </li>
      <li>
        <strong>Full house:</strong> the higher three of a kind, then the higher
        pair.
      </li>
      <li>
        <strong>Flush and high card:</strong> the highest card, then the next,
        down to the fifth.
      </li>
      <li>
        <strong>Three of a kind:</strong> the higher three, then the kickers.
      </li>
      <li>
        <strong>Two pair:</strong> the higher top pair, then the lower pair,
        then the kicker.
      </li>
      <li>
        <strong>One pair:</strong> the higher pair, then the three kickers in
        order.
      </li>
    </ul>
    ${renderKicker()}
    <p>
      Only five cards count. Above, your pair of kings plays with your queen,
      the 8 and the 7: the 4 and the 2 are your sixth and seventh cards, and
      they never matter.
    </p>

    <h2>Split pots</h2>
    <p>
      When the two best hands are made of the same ranks, the hand is a tie and
      the pot is split evenly between them. Suits never break a tie: no suit
      ranks above another.
    </p>
    ${renderSplitPot()}

    <h2>Hands beginners misread</h2>
    <ul>
      <li>
        A straight does not wrap around the ace: Q, K, A, 2, 3 is not a
        straight.
      </li>
      <li>
        Four cards of one suit, or four in a row, make nothing yet: a flush and
        a straight need all five.
      </li>
      <li>
        A flush needs one suit, not cards in a row. Five in a row of one suit is
        a straight flush.
      </li>
      <li>
        With three pairs among your seven cards, only the two highest count, and
        your best other card is the kicker.
      </li>
      <li>
        With two three of a kinds, you have a full house: the higher three and
        two cards of the lower three as the pair.
      </li>
    </ul>

    <h2>How often each hand comes</h2>
    <p>
      If you stay in until the river, these are the chances that your seven
      cards make each hand:
    </p>
    ${renderFrequencies()}
    <p>
      With seven cards, high card comes less often than one pair or two pair.
      The rankings come from five-card poker, where every kind of hand is rarer
      than the one below it.
    </p>

    <h2>Practice</h2>
    <p>
      Play the showdowns in
      <a class="text-link" href="/learn/hand-rankings"
        >Poker hand rankings: learn which hand wins by playing</a
      >, then try hands against bots on the
      <a class="text-link" href="/learn">Learn</a> page. At any table, tap your
      hand's name under the board to see the rankings. New to poker? Start with
      <a class="text-link" href="/help/how-to-play-texas-holdem"
        >how to play Texas Hold'em</a
      >.
    </p>
  `;
}
