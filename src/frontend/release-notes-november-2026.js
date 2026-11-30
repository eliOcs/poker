import { html } from "lit";

export const november2026ReleaseNotes = html`
  <h2>November 30, 2026</h2>
  <h3>New Features</h3>
  <h4>Learn</h4>
  <ul>
    <li>
      A new Learn page in the navigation gathers the training modes: the preflop
      trainer and Play vs Bots
    </li>
  </ul>
  <h4>Preflop Trainer</h4>
  <ul>
    <li>
      Practice six-handed, 100 BB cash-game preflop decisions at a real table:
      watch the action play out up to your turn, then choose your action mix and
      raise size
    </li>
    <li>
      Lessons cover opening, facing opens, 3-bets, and 4-bets from every
      position, from the lojack to the big blind
    </li>
    <li>
      Graded feedback explains the recommended actions for your hand, with key
      takeaways, the reference ranges, and the likely holdings of the opponent
      who acted before you
    </li>
  </ul>
  <h4>Play vs Bots</h4>
  <ul>
    <li>
      Play a private six-handed table against five bots powered by a poker
      solver engine
    </li>
    <li>
      Each of your decisions is graded against the solver's strategy, with its
      three most likely plays and how often it chooses them
    </li>
    <li>
      Open the hand rankings to see your chance of ending with each hand by the
      river, and the cards still to come that would make it
    </li>
    <li>
      Bots always show the hand that won the pot, and stacks below 20 BB are
      topped up to 100 BB between hands
    </li>
    <li>
      Rankings in big blinds per 100 hands and the full hand history are
      available from the table menu
    </li>
  </ul>
  <h4>Hand Rankings</h4>
  <ul>
    <li>
      Tap your current hand under the board to see all ten poker hands from best
      to worst, with examples and your hand highlighted
    </li>
  </ul>
  <h4>Tournament Start Emails</h4>
  <ul>
    <li>
      When a multi-table tournament starts, registered players receive an email
      with a link that signs them in on any device and takes them to their table
    </li>
    <li>
      Tables count down one minute before the first hand, so players have time
      to take their seats
    </li>
  </ul>
  <h3>Improvements</h3>
  <ul>
    <li>
      Action buttons keep fixed positions, and a button that just appeared
      ignores presses that started before it, preventing misclicks when your
      turn opens
    </li>
    <li>
      A short pause before each turn makes fast actions by bots and quick
      players easier to follow
    </li>
    <li>
      Navigating Back or Forward away from a table, for example with an
      accidental swipe, now asks whether to stay or leave
    </li>
    <li>
      Editing your avatar from a table keeps your seat connected, and a sound
      and a warning point you back if your turn comes while you are away
    </li>
    <li>
      After folding, change which cards to show until the hand ends, or tap a
      single card to flip it; your choice is revealed when the hand is over
    </li>
    <li>
      Cash game players can buy in during a hand and are dealt into the next one
    </li>
    <li>
      Tournament tables announce each new blind level, and the lobby shows the
      blind schedule before the start, with rebuy levels marked
    </li>
    <li>
      Guests watching a table or tournament are told so, with a button to sign
      in, and Late Register from a table opens the sign-up form directly
    </li>
    <li>
      Table amounts can be shown in big blinds or currency from Settings, while
      the table's blinds always show in currency
    </li>
    <li>
      Bet and raise sizes move in the table's smallest chip, as at a live table
    </li>
    <li>
      Dialogs support keyboard focus, have larger aligned close buttons, and the
      mobile navigation drawer closes after choosing a page
    </li>
    <li>
      Refined table, action panel, and avatar editor layouts on small and large
      screens
    </li>
  </ul>
  <h3>Bug Fixes</h3>
  <ul>
    <li>
      Fixed flushes being compared only by their highest card, so an ace-king
      flush now beats an ace-queen flush
    </li>
    <li>
      Fixed a betting round ending after a short all-in while the previous
      raiser still owed the difference
    </li>
    <li>
      Fixed a player whose blind took their whole stack being asked to act
      instead of being all-in
    </li>
    <li>Fixed the dealer button appearing on the wrong seat in hand history</li>
    <li>
      Fixed profile results when a player posted an ante and a blind in the same
      hand, and hands played counting players who were not dealt in
    </li>
    <li>
      Fixed a Sit &amp; Go's final hand missing from hand history when the
      blinds alone decided it
    </li>
    <li>
      Fixed multi-table tournament players occasionally staying on their old
      table after being moved
    </li>
    <li>
      Fixed board cards replaying their deal animation when the winner is shown,
      and a player's previous action staying visible while they act again
    </li>
    <li>
      Fixed hand history not naming the winning hand when an uncontested winner
      showed their cards
    </li>
    <li>
      Fixed refreshing a page with a dialog open, and dialogs opening while the
      connection was lost
    </li>
  </ul>
`;
