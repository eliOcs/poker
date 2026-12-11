import { html } from "lit";

/** How to create a table, invite friends and deal the first hand. */
export function renderHostAHomeGame() {
  return html`
    <p>
      Pluton Poker runs a Texas Hold'em home game in the browser. One person
      creates a table and sends its link, and everyone who opens the link can
      take a seat. Nobody downloads anything or creates an account, and the
      chips are play money.
    </p>

    <h2>Create a table</h2>
    <p>On the <a class="text-link" href="/">home page</a>, choose:</p>
    <ul>
      <li>
        <strong>The game type.</strong> In a cash game, players buy in for the
        chips they want and leave whenever they like. A Sit &amp; Go is a
        tournament on one table: everyone starts with the same stack, the blinds
        rise as it goes, and it ends when one player has all the chips.
      </li>
      <li>
        <strong>The stakes</strong> of a cash game, from $0.01/$0.02 up to
        $10/$20, or the <strong>buy-in</strong> of a Sit &amp; Go and how fast
        its blinds rise.
      </li>
      <li>
        <strong>The table size:</strong> heads-up for two players, 6-max, or a
        full ring of nine.
      </li>
    </ul>
    <p>Press <strong>Create Game</strong> and you arrive at your new table.</p>

    <h2>Invite your friends</h2>
    <p>
      Open the table's menu and press <strong>Copy Link</strong>, or
      <strong>Share</strong> on a phone to send it straight to an app. Paste the
      link in your group chat: its preview tells your friends the stakes and who
      is already sitting.
    </p>

    <h2>Take your seats</h2>
    <p>
      Everyone who opens the link sees the table. Press <strong>Sit</strong> to
      take a seat. At a cash game you then choose how many chips to bring,
      between 20 and 100 big blinds. In a Sit &amp; Go everyone gets the same
      stack.
    </p>

    <h2>Deal the first hand</h2>
    <p>
      As soon as two players have chips, anyone seated can press
      <strong>Start Game</strong>. From then on the hands are dealt one after
      another, and players who arrive later sit down between hands. Every hand
      is saved, so you can replay it afterwards from the table's hand history.
    </p>

    <h2>Play as a guest, or sign in</h2>
    <p>
      You can play without an account. If you sign in with your email address, a
      link arrives in your inbox, with no password to remember. Your name,
      avatar and games then follow you to every device, and the games you played
      as a guest become part of your account.
    </p>

    <h2>Bigger games</h2>
    <p>
      For more players than one table holds, run a
      <a class="text-link" href="/mtt">multi-table tournament</a>: players
      register, and the tournament seats them at as many tables as it needs.
    </p>
  `;
}
