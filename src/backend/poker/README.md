# Poker engine

Texas Hold'em rules and the game state they operate on. Everything the server
knows about a table is one plain `Game` object (`game.js`). Modules here are
functions that read or mutate it.

## Rules versus runtime

Most modules are **pure rules** with no I/O, timers or logging: betting and
turn order, dealing, pots and side pots, hand evaluation, showdown, player
views, tournament blinds. They take a game and mutate it or compute something
from it, and they are unit tested directly against constructed states.

A few modules form the **runtime** that drives those rules:

- `game-engine.js` owns each table's tick timer and the hand lifecycle. It
  starts hands, records history and emits broadcast events.
- `game-tick.js` is pure despite its role. Given a game, it advances counters
  and returns a `TickResult` describing what should happen next: deal the next
  street, act for a timed-out player, clear the finished hand off the table,
  start a hand. The engine then performs
  those effects. Separating the decision from the effect keeps all time-based
  behavior testable without fake timers.
- `hand-history/` records the hand as it happens, appends it to disk when
  the hand ends and reads those files back, checking every hand.
  `recovery.js` rebuilds a game from the hands it reads.

**Time is counted in ticks, not wall-clock time.** A tick is one second. Clocks
and delays are tick counters, so `TIMER_SPEED` (used by e2e tests) speeds up
every timer uniformly, and tests can advance time by calling `tick`. The
player view carries the tick's length (`tickMs`) so that the browser's own
input guard scales along with it.

**Each turn opens after a pause of half a tick.** When betting hands a player
the turn, the turn is pending at first. The acting seat is highlighted, but
the player is offered only pre-actions, and bets sent early are rejected.
Queued pre-actions and bots wait too, but a player sitting out is acted for
at once: nobody is there to watch or to sit back in. A tick is too coarse for a
pause this short, so the engine opens the turn with a timer of its own,
cleared along with the tick. Without the pause, a run of instant actions
would reach the next human before anyone could see what happened.

**Randomness** goes through `rng.js`. In production it uses `Math.random`. With
`RNG_SEED`, each table carries a seeded generator of its own, started from the
seed, so tests replay the same deals. A table's deals then depend on nothing
else on the server, which lets e2e tests share one server and run in parallel.

## Actions

Player actions (`actions.js`) are plain functions `(game, payload)` that
validate the move against the current state and apply it. Invalid moves
throw. The WebSocket layer (`../websocket-handler.js`) calls them by name.
After a betting action, `processGameFlow` advances the hand: it closes the
betting round, deals the next street or goes to showdown.

Dealing, blinds and showdown are **generators** that yield between steps, such
as each card dealt. The engine runs them to completion, while tests can step
through them with `.next()` and assert on intermediate states.

Bets and raises move in the table's smallest chip, the largest standard
denomination that divides both blinds, as at a live table. The minimum raise
and an all-in are the exceptions, because a short all-in or a split pot can
leave amounts off that grid. One function, `snapToStep` in `src/shared`,
defines the rule: the server rejects any amount it would change, and the
client and the bots snap to it, so no side can produce an amount the other
refuses.

A tournament player who sits out still posts blinds, as on online sites, and
is dealt into the hands they post in. They stay in such a hand until they
fold: the server checks for them when that is free and folds otherwise. So an
all-in blind goes to showdown, and the blinds always go to someone, even when
everyone at the table sits out.

Seats form a ring; iteration wraps with modulo (`seat-index.js`). A seat that
may not exist, such as the acting seat between turns, is `undefined`, never a
sentinel index.

## Player views

`player-view.js` turns the game into what one seat may see. Opponents' hole
cards are hidden unless shown at showdown or voluntarily shown, or won
uncontested at a bot table, where the winner always shows. Outside bot
tables, a player who folds may choose to show, but the cards stay hidden until the hand ends, and to
the players still in it the choice looks the same as a muck: seeing a folded
hand would change how they play the rest of it. Since nothing is revealed
before then, the choice stays open: the folded player can change which cards to
show until the hand ends. Only the viewer receives their
available actions, with legal bet ranges and their chip step, and, while
waiting for their turn, what a queued call would cost. Both the hiding and the computation
of legal moves happen on the server, so the client cannot reveal hidden cards
or attempt illegal moves.

Two pot figures exist on purpose. `collectedPot` holds chips already gathered
from earlier rounds and antes. `totalPot` adds the bets in front of players.
The board shows `totalPot` while bets animate into the middle, so the number
does not jump. Pot-sized bet presets are also based on it.

## River odds

`river-odds.js` gives, for hole cards and a board, the exact chance of each
final hand category by enumerating every runout (`river-outcomes.js`). That
means 1,081 boards on the flop and 46 on the turn, quick enough to run on
demand and cache. Before the flop there are 2,118,760 boards, which takes
seconds per hand, so `preflop-river-outcomes.json` stores the outcomes of the
169 starting hands. They are written in fixed suits (`starting-hands.js`) and
mapped to the real ones on lookup. After changing how outcomes are counted,
regenerate it with `npm run generate:preflop-odds` (about 90 seconds on 12
cores).

Each category also gets an example: the most frequent shape of the five cards
that make it. Cards still to come show only what the hand needs from them: a
rank for pairs and straights, a suit for flushes, the exact card for straight
flushes, and nothing for kickers. Showing only that much lets one example
cover many runouts. The made cards are chosen first and the kickers second,
so a varying kicker does not split the count. Ties go to the higher ranks.

## Hand history

Hands are stored in [Open Hand History](https://hh-specs.handhistory.org/)
format, one JSON object per hand appended to `<table-id>.ohh`, each followed
by a blank line. Recovery skips a malformed last entry that lacks it, as a
write cut short, and refuses any other malformed entry. The writer drops
such an entry before it appends the next hand, so the two never run
together, and ends with a blank line a last hand that lacks only that. It
touches only the end of the file, so the hands before it stay as written. Tournament
results use [Open Tournament Summary](https://ts-specs.handhistory.org/)
(`tournament-summary.js`). Following the specs, amounts in these files are
decimal dollars. The code that writes these files or reads amounts from
them converts with `to-cents.js`, and game state is integer `Cents`. Seats follow the same rule: the files number them
from 1, as players do, while memory uses the 0-based `SeatIndex` of
`game.seats`. Only the readers and writer of `.ohh` files (`io.js`, and
`parse.js` for recovery) convert, so the rest of the code never adds or
subtracts 1.

A hand lists everyone at the table, as the spec asks, and marks those sitting
out of it with `is_sitting_out`, set to `false` for those dealt in. Recovery
seats exactly the players the last hand lists, those sitting out of it
sitting out. A hand where no player carries the flag was written before
then and lists only the players dealt in, so from one of those recovery also seats the players
earlier hands named whose seats no one took since. Profiles
count, date and link only the hands a player was dealt into.

A hand is written only once it has finished completely, after every player's
show-or-muck choice, so its record holds every show and muck. A choice still
open when the next hand's countdown clears the table, or when a bot table
closes, ends as a muck.

`view.js` and `replay.js` build the history pages and step-by-step replays from
stored hands. They apply the same privacy rule as live views, so history never
reveals cards that were not shown.
