import { html } from "lit";

export const december2026ReleaseNotes = html`
  <h2>December 23, 2026</h2>
  <h3>New Features</h3>
  <h4>Learn the Basics</h4>
  <ul>
    <li>
      New to poker? Four interactive chapters teach Texas Hold'em at a real
      table, with Charon, your coach and opponent, explaining each step
    </li>
    <li>
      Learn how a hand works, the hand rankings, blinds and positions, and
      no-limit betting with all-ins and side pots
    </li>
    <li>
      The Learn page checks off the chapters you finish and suggests what to do
      next, with no account needed
    </li>
  </ul>
  <h4>Table Chat</h4>
  <ul>
    <li>
      A chat panel beside the action buttons lets you talk at any time, even
      during your turn; on phones it opens from a button and closes when your
      turn starts
    </li>
    <li>
      The panel also logs the game: every action, the board, the cards shown,
      who wins each pot, and players joining or leaving
    </li>
    <li>
      Tournament tables announce new blind levels, eliminations, and players
      moving between tables
    </li>
  </ul>
  <h4>Voice Messages</h4>
  <ul>
    <li>
      Hold the microphone button to talk to the table, and let go to send; a
      bubble over the seat shows who is talking
    </li>
  </ul>
  <h4>Side Pots</h4>
  <ul>
    <li>
      The table and hand replays show the main pot and each side pot separately,
      and name the winner of each one
    </li>
  </ul>
  <h4>Help</h4>
  <ul>
    <li>
      A new Help page in the navigation explains how to host a home game, the
      rules of Texas Hold'em, the hand rankings, and how betting works
    </li>
  </ul>
  <h4>Shared Links</h4>
  <ul>
    <li>
      Links to hands and player profiles now preview with their own picture: the
      winner, their cards and the board, or the player's avatar and results
    </li>
    <li>
      Links to tables and tournaments describe the game you are inviting people
      to
    </li>
  </ul>
  <h3>Improvements</h3>
  <ul>
    <li>
      Play vs Bots: tap a bot that has acted in the hand to see the range of
      hands it is expected to hold, based on its actions so far
    </li>
    <li>
      Play vs Bots: when you face a bet, the hand rankings show the price of a
      call and the equity you need to break even
    </li>
    <li>
      Play vs Bots: bots think through more turn and river decisions as they
      play, instead of relying only on a precomputed strategy
    </li>
    <li>
      Tables and tournaments, including those still open for registration, now
      come back as they were after a site update
    </li>
    <li>Bet a third of the pot with one tap after the flop</li>
    <li>
      Finished tournaments show how long they lasted instead of the estimated
      duration
    </li>
    <li>
      The app loads faster, especially on slow connections and return visits
    </li>
    <li>
      Card suits are drawn in pixel art and look the same on every device, and
      long articles use a font that is easier to read
    </li>
    <li>
      All-in players show ALL-IN in place of their empty stack, leaving room for
      their hand at showdown
    </li>
    <li>
      Betting buttons no longer change height when your turn starts, and single
      buttons no longer stretch across wide screens
    </li>
  </ul>
  <h3>Bug Fixes</h3>
  <ul>
    <li>
      Fixed players being able to raise again after an all-in smaller than a
      full raise; they can now only call or fold
    </li>
    <li>
      Fixed the odd cents of a split pot always going to the same seat; they now
      go to the first winners to the left of the button
    </li>
    <li>
      Fixed tournament players who are sitting out being unable to win a hand
      after going all-in from the blinds
    </li>
    <li>
      Fixed the blind order skipping a player, or a heads-up hand not starting,
      when a tournament blind took a player's last chips
    </li>
    <li>
      Fixed tournament players being charged an extra big blind when they sat
      back in
    </li>
    <li>
      Fixed a tournament sometimes declaring a winner while a hand was still
      being played at another table
    </li>
    <li>
      Fixed wrong or missing Sit &amp; Go places when players were eliminated
      while sitting out or in the same hand
    </li>
    <li>
      Fixed players who joined a Sit &amp; Go during a hand being able to act in
      it without cards
    </li>
    <li>
      Fixed hand history showing an extra side pot after a fold, leaving side
      pots out of the hand list, and counting a returned bet as a win
    </li>
    <li>Fixed Play vs Bots not grading decisions you chose before your turn</li>
  </ul>
`;
