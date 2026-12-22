import { html } from "lit";

/**
 * Six seats clockwise from the button, each where the table draws it in
 * portrait: the button at the bottom, then up the left side and down the
 * right.
 * @type {{ short: string, name: string, slot: string }[]}
 */
const SIX_SEATS = [
  { short: "BTN", name: "Button", slot: "bottom" },
  { short: "SB", name: "Small blind", slot: "lower-left" },
  { short: "BB", name: "Big blind", slot: "upper-left" },
  { short: "UTG", name: "Under the gun", slot: "top" },
  { short: "HJ", name: "Hijack", slot: "upper-right" },
  { short: "CO", name: "Cutoff", slot: "lower-right" },
];

function renderPositions() {
  return html`<figure>
    <ol class="positions">
      ${SIX_SEATS.map(
        ({ short, name, slot }) =>
          html`<li style=${`grid-area: ${slot}`}>
            <strong>${short}</strong> ${name}${
              short === "BTN"
                ? html`<span class="dealer-button" aria-hidden="true">D</span>`
                : ""
            }
          </li>`,
      )}
    </ol>
    <figcaption>
      Six seats, clockwise from the button. The blinds sit to its left.
    </figcaption>
  </figure>`;
}

/** @param {string[]} order */
function renderOrder(order) {
  return html`<ol>
    ${order.map((seat) => html`<li>${seat}</li>`)}
  </ol>`;
}

/** Who pays the blinds, who acts when, and what each player may do. */
export function renderPokerBettingRules() {
  return html`
    <p>
      Every hand of Texas Hold'em is played in rounds of betting, and the same
      rules run every round: who puts chips in before the cards are dealt, who
      acts first, and what you can do when it is your turn. This article
      explains them at a table of six. They work the same way with more or fewer
      players.
    </p>
    <p>
      Rather learn by playing? In
      <a class="text-link" href="/learn/betting-basics"
        >Poker blinds, positions and actions: learn by playing</a
      >, a coach deals you three hands as the button goes round, and you play
      each from a different seat.
    </p>

    <h2>The blinds</h2>
    <p>
      Before any card is dealt, the two players to the left of the dealer button
      put in forced bets called the <strong>blinds</strong>. They are blind
      because nobody has seen their cards yet.
    </p>
    <ul>
      <li>
        <strong>Small blind:</strong> the first player to the button's left
        posts the small blind, usually half the big blind.
      </li>
      <li>
        <strong>Big blind:</strong> the next player posts the game's basic bet.
        Stakes are named after the blinds: at $1/$2 the small blind is $1 and
        the big blind $2.
      </li>
    </ul>
    <p>
      The big blind counts as a bet, so to play the hand everyone else must at
      least call it. Without the blinds, players could wait for aces at no cost.
      With them, every hand has a pot worth winning.
    </p>
    <p>
      After every hand the button moves one seat clockwise, and the blinds move
      with it, so each player pays them once per trip round the table, an
      <strong>orbit</strong>. In tournaments the blinds also go up at set times,
      so play gets faster as the stacks shrink against them.
    </p>

    <h2>The big blind's option</h2>
    <p>
      If nobody raises before the flop, the big blind has already matched every
      bet, but still gets a turn when the action comes back round. The big blind
      can <strong>check</strong> to see the flop for free, or
      <strong>raise</strong>.
    </p>

    <h2>Positions at the table</h2>
    <p>
      Each seat is named for where it sits from the button, and the names move
      with the button every hand.
    </p>
    ${renderPositions()}
    <ul>
      <li>
        <strong>Under the gun (UTG):</strong> first to act before the flop, with
        the whole table still to act behind.
      </li>
      <li>
        <strong>Hijack (HJ) and cutoff (CO):</strong> the two seats before the
        button. The cutoff is the button's right-hand neighbor.
      </li>
      <li>
        <strong>Button (BTN):</strong> acts last on the flop, the turn and the
        river: the best seat at the table.
      </li>
      <li>
        <strong>Small blind (SB) and big blind (BB):</strong> act last before
        the flop, having put in their blinds, then first after it.
      </li>
    </ul>
    <p>
      At a full table of nine, three more seats sit between the big blind and
      the hijack: UTG+1, UTG+2 and the lojack. Players also speak of early
      position (the first seats to act), middle position and late position (the
      cutoff and the button).
    </p>

    <h2>Who acts first</h2>
    <p>
      Play always goes clockwise, one player at a time. Where it starts depends
      on the round.
    </p>
    <h3>Before the flop</h3>
    <p>
      The blinds are already in, so the player to the big blind's left acts
      first, and the big blind acts last:
    </p>
    ${renderOrder([
      "Under the gun",
      "Hijack",
      "Cutoff",
      "Button",
      "Small blind",
      "Big blind",
    ])}
    <h3>On the flop, the turn and the river</h3>
    <p>
      The first player still in the hand to the button's left acts first, and
      the button, if it is still in, acts last:
    </p>
    ${renderOrder([
      "Small blind",
      "Big blind",
      "Under the gun",
      "Hijack",
      "Cutoff",
      "Button",
    ])}
    <p>
      Players who fold drop out of the order. With only two players, the button
      posts the small blind, acts first before the flop and last after it.
    </p>

    <h2>Why position matters</h2>
    <p>
      Acting later means you see what the others do before you decide. If they
      check, you can bet and take the pot, or check too and see the next card
      for free. If one of them bets big, you can fold without having put in more
      chips. Acting first, you decide in the dark.
    </p>
    <p>
      That is why the button is the best seat and the blinds the worst: they
      have chips in already and act first on every round after the flop.
      Experienced players play more hands from late position and fewer from
      early position.
    </p>

    <h2>What you can do on your turn</h2>
    <p>Your choices depend on whether someone has bet in this round.</p>
    <h3>Nobody has bet yet</h3>
    <ul>
      <li><strong>Check:</strong> stay in without adding chips.</li>
      <li>
        <strong>Bet:</strong> put in chips, which the others must match to stay
        in.
      </li>
    </ul>
    <h3>Someone has bet</h3>
    <ul>
      <li><strong>Fold:</strong> give up your cards and the pot.</li>
      <li><strong>Call:</strong> match the bet.</li>
      <li>
        <strong>Raise:</strong> make the bet bigger, so everyone else must match
        the new amount.
      </li>
    </ul>
    <p>
      You may fold when nobody has bet too, but checking keeps you in for free.
      Before the flop the big blind counts as a bet, so the first player can
      only fold, call or raise.
    </p>

    <h2>Raise to, not raise by</h2>
    <p>
      A raise is named by the total it makes for the round. With a big blind of
      $2, "raise to $6" means you put $6 in front of you: the $2 to call, and $4
      more. If you are the big blind, your $2 is already in, so raising to $6
      costs you $4.
    </p>
    <p>
      Pluton Poker's buttons say "Raise to" for this reason, and each round
      starts afresh: on the flop, a bet of $6 is $6 even if you put chips in
      before.
    </p>

    <h2>When a round of betting ends</h2>
    <p>A round ends once every player still in the hand has had a turn and:</p>
    <ul>
      <li>everyone checked, or</li>
      <li>everyone has put in the same amount since the last bet or raise.</li>
    </ul>
    <p>
      A raise starts the count again: every player who already acted gets
      another turn, to call it, raise again or fold. If everyone else folds, the
      last player in wins the pot at once, without showing their cards.
    </p>

    <h2>How much to bet</h2>
    <p>
      The rules only set the smallest bet and raise you may make, and you may
      bet up to all your chips. Within those limits, a few sizes are common:
    </p>
    <ul>
      <li>
        <strong>Before the flop:</strong> a first raise of 2 to 3 big blinds.
      </li>
      <li>
        <strong>After the flop:</strong> a bet of a third of the pot to the
        whole pot. Half the pot is a good default.
      </li>
    </ul>
    <p>
      At Pluton Poker's tables, buttons above the slider pick these sizes for
      you: 2.5 BB and 3 BB before the flop, and 1/3, 1/2 and the pot after it.
    </p>
    <p>
      The minimum raise, going all-in and side pots are explained in
      <a class="text-link" href="/help/no-limit-holdem-betting"
        >no-limit Hold'em betting rules</a
      >.
    </p>

    <h2>Practice</h2>
    <p>
      Play the three hands of
      <a class="text-link" href="/learn/betting-basics"
        >Poker blinds, positions and actions: learn by playing</a
      >, then try hands against bots on the
      <a class="text-link" href="/learn">Learn</a> page. New to poker? Start
      with
      <a class="text-link" href="/help/how-to-play-texas-holdem"
        >how to play Texas Hold'em</a
      >, and check which hand wins in
      <a class="text-link" href="/help/poker-hand-rankings"
        >poker hand rankings</a
      >.
    </p>
  `;
}
