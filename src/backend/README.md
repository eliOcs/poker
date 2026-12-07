# Backend

One Node.js process serves the frontend, the JSON APIs and the WebSocket
connections, and runs every live game. `server-app.js` wires the pieces together
and owns the in-memory state: cached users, live games, open connections and the
MTT manager. `index.js` only hands it the environment, listens and shuts it down
on a signal, so the whole server runs in tests on a free port. Poker rules live in [`poker/`](poker/README.md). This directory covers
everything around them.

![Backend dependency graph](../../doc/deps-backend.svg)

## Requests and connections

**HTTP** uses Node's `http` module with a small router. `http-routes.js`
composes the route modules (`*-routes.js`). It also serves the single-page app
and static files, with gzip and ETags. Frontend files and Lit are served
straight from the source tree and `node_modules`, so there is no build step.
Every route handler receives the request's canonical log (see
[Logging](#logging)) and adds its context to it.

**WebSocket** (`ws` package) connections attach to one game or one tournament
when they upgrade. If an authenticated client upgrades for a game or tournament
that no longer exists (or another learner's private bot table), the server
completes the upgrade and immediately closes the socket with application close
code `4404` without attaching it, so the browser can tell a missing resource
apart from a network drop. Clients send JSON intents with an `action` field.
`client-message.js` lists every intent a client may send as a schema, and
`ws-message-handler.js` parses each message against it, then executes it. Messages name no seat: an action
always applies to the sender's own, so nobody can act for another player. The
server pushes:

- `gameState`: a view built separately for each player (see
  [player views](poker/README.md#player-views)). It is sent whenever the game
  changes, including on each clock tick while a timer runs.
- `tournamentState`: MTT standings, tables and clock.
- `social` (chat and emotes) and `history` (a hand was recorded).

The server sends the full view every time rather than diffs, which keeps
clients stateless: a client that reconnects simply receives the current view.
Diffs are a possible later optimization if traffic ever matters. A heartbeat
closes dead connections.

**Rate limiting.** HTTP requests and WebSocket actions share one budget per
session, falling back to the IP address. Creating guest accounts has its own
limit. Behind the proxy, client IPs come from `X-Forwarded-For`, trusted only
from `TRUSTED_PROXY_CIDRS`.

## Identity and sign-in

Anyone can play without an account. The first request creates a guest user,
which is persisted, and stores its ID in the `phg` cookie. Signing in uses
passwordless email links (`sign-in*.js`, sent through AWS SES by `email.js`).
Completing sign-in merges the guest into the registered account. Hand
histories, activity rows, live seats and open connections are all rewritten
to the registered ID, so nothing played as a guest is lost. The guest's tables that left memory are brought back first, so its seats there
are checked and moved like any other. One player cannot hold two seats, so
sign-in is refused while the guest sits
at a table where the account sits, unless its tournament is over; there the
guest's seat keeps the guest's ID. So does a recorded hand where both sat:
with the guest gone, no profile counts that seat and the merged session
sees only the cards it showed, but the record keeps it. A history file is rewritten
only if every hand in it reads as valid, and one that does not stops the merge. The merge runs without yielding, its
history files rewritten synchronously, so no seat can be taken between that
check and the move of the seats.

Sign-in tokens are short-lived and kept in memory. On a single instance this is
enough: a restart only invalidates links that have not been used yet. Old
guests that no recorded hand lists, even as sitting out, are deleted
periodically.

When an MTT starts, every other registered player gets an email
(`tournament-start-emails.js`) whose sign-in link leads back to it. An MTT
takes time to gather its players, so they often register on one device and
play on another, where they are guests; the link signs in whichever device
opens it. The link points at the lobby rather than a table because the lobby
sends a seated player on to their current table, and tables break and
rebalance. A player did not ask for this link, so it neither replaces nor is
replaced by the link they requested last. Once it has expired or been used,
it still carries the tournament and the email, so the page asks the player to
sign in again from the tournament. A Sit & Go sends no email: it is quick,
needs no account, and its players are at the table when someone presses
Start.

## Persistence

| Store                    | Holds                                                           | Why                                                                                 |
| ------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Memory                   | Live games, tournaments, connections, sign-in tokens            | Single process; play reaches disk only between hands                                |
| `data/poker.db` (SQLite) | Users (guests and registered), who played at which table or MTT | Accounts and indexed lookups for profiles and history                               |
| `data/<id>.ohh`          | Every hand at a table, appended as it finishes                  | Open format, append-only, one file per table. This is the system of record for play |
| `data/<id>.ots`          | Tournament summaries                                            | Open format for results                                                             |
| `data/<id>.game.json`    | A table's state between hands                                   | Restores live games after a restart; never the record of play                       |

`DATA_DIR` sets the directory; production mounts it from a dedicated EBS volume
(see [infrastructure](../../doc/infrastructure.md)).

SQLite runs in WAL mode through the built-in `node:sqlite`. Migrations in
`store-migrations.js` are append-only. Each one's position is recorded in
`PRAGMA user_version`, and they run in a single transaction at startup. The
expected schema is then validated, so an incompatible database stops the
server instead of corrupting data. There is no tournaments table: tournament
state lives in memory and in OTS files, and `tournament_id` in the activity
tables is only a grouping key.

**Saved games.** So that a deploy does not end games in progress, a cash game,
Sit & Go or bot table is saved whole as JSON (`poker/saved-game.js`) after each
hand it records, which is written first, both before the next hand is dealt: so
the save holds the table as it stood between the two, without the finished hand,
which its history holds, and never runs ahead of the history. It is saved again
when it leaves memory, at eviction (`game-eviction.js`) or shutdown. A hand in
progress then is lost and logged: the table comes back as saved before it. A
save that fails removes the previous one. A hand that fails to reach its history
is logged, and later saves still hold the table as it is, so the history then
misses that hand rather than the players their chips. A table not in memory is
loaded from its save, the only record of its seats and stacks: a table with a
history but no save, or a save it refuses, is logged and stays closed. Loading
checks the save's format version, raised when old saves no longer fit, then
parses the table with a schema that leaves out
what a table between hands never holds. A running Sit & Go's
profile results rank its players from its save. Signing a guest in moves its seats in the saves too, even in the middle of a hand.
Finished MTTs are rebuilt from their OTS summary for viewing. A running MTT is
not restored after a restart.

## Tournaments

A **Sit & Go** is a single game with tournament state, such as the blind clock
and finishing positions, attached to it.

A **multi-table tournament** is coordinated by the MTT manager (`mtt.js`). Each
table is an ordinary game of kind `mtt`. The manager handles registration,
seating, rebuys and the blind clock, and responds to the end of every hand. It
eliminates busted players, then breaks or rebalances tables. The `mtt-*.js`
modules each own one policy or lifecycle step, and `mtt.js` orchestrates them.
The starting tables count down a minute before the first hand, so players who
learn of the start from its email have time to reach their table; the blind
clock already runs, as in a live tournament. Tables formed later, after a
break or a rebalance, wait only a few seconds.
Blind structures adapt to the number of entrants and the chosen speed
(`tournament-schedule.js`, `src/shared/tournament.js`).

A tournament **result** is the prize for a player's place minus every buy-in
they paid, rebuys included. One function projects it while play goes on
(`rankTournamentField` in `poker/ranking.js`). A Sit & Go feeds it the table's
seats. An MTT feeds it the tournament's entrants, because one table holds only
part of the field. Running results come from live state: lobby standings and
profiles read the same projection. A running MTT exists only in memory. Its
hand histories cannot rebuild it. Once a tournament finishes, its OTS summary
is the record. Chips brought to the table (`totalBuyIn`) only rank cash and bot
tables.

## Lessons

`/learn` lists two training modes. `/learn/preflop` is a preflop trainer
(`learn*.js`). The server deals a scenario and grades the submitted strategy
against reference charts in `learn-ranges.json`. The answer is revealed only
after the submission. Scenarios are stateless identifiers: no game, connection
or stored progress is involved. The pre-decision action sequence also comes from
the server as replay snapshots, so the browser never derives poker actions or
answers itself. The charts come from a book; see
[Preflop lessons](../../doc/learn.md) for their source, extraction and the
teaching decisions.

## Bot tables

"Play vs bots" (`bot-*.js`) gives a learner a private six-handed table against
five bots. It is an ordinary in-memory game of kind `bots`, so betting, pots
and showdown are the same code as everywhere else. What differs:

- **Recorded, but kept off profiles.** Hands are written to the table's OHH
  file like any other, so the table has rankings with BB/100 and a hand
  history. Only the learner gets an activity row, which sign-in merges like
  any other; bots are not users. Player profiles skip bot tables: practice
  against bots is not a result against people. An evicted or restarted bot
  table is restored when the learner opens its URL again, from its saved
  game. Profiles recognize its hands by the roster's bot ids, which are
  therefore permanent. The hand history cannot say how a bot chose, so each
  `bot_action` log line carries the engine request, the strategy it returned
  and the sampled draw. Replaying a logged request through the same engine
  binary and blueprint reproduces that strategy.
- **Private.** Only the seated learner may connect, nobody else can sit, and
  the learner cannot give up the seat. Leaving (`DELETE /api/learn/bots`) or
  opening a new table ends the live table, after recording the hand that just
  ended; its URL resumes it from its save. With nobody to talk to, chat and
  emotes are neither offered nor relayed.
- **Variable cash-game stacks, always six, no clock.** Every seat starts at
  a full stack, and stacks carry over between hands like a real cash game. A
  stack that falls below the usual minimum cash-game buy-in tops back up to a
  full stack between hands, recorded in its buy-in so rankings still show the
  session's net result. A hand is dealt only while all six seats play. With no
  action clock there is nothing to sit out from, so the learner cannot sit
  out; a disconnect still sits them out, which pauses the table until they sit
  back in.
- **No show-or-muck choices.** The table is for learning, so a player who
  wins without a showdown shows their hand, and the hand history records it
  as shown. A folded hand is simply gone: the learner gains nothing from
  showing it to bots, so the choice is never offered.
- **Bots act on broadcasts.** Every state broadcast runs the bot driver. When
  a bot is to act, it asks the engine once for that decision, samples the
  returned mix with the game's RNG (so `RNG_SEED` keeps e2e runs
  reproducible) and applies the action through the same
  path as a WebSocket action. If the engine fails, the bot checks or folds.
- **The learner's decisions are graded.** When the learner is next to act,
  the driver asks the engine what it would play in their spot, and grades their
  action against that mix once it is recorded (`decision-feedback.js`). It
  asks before their turn opens, so a pre-action, played as it opens, is graded
  too. A
  mixed strategy has no single right answer, so an action is optimal when the
  engine takes it often, close when it does so rarely or with a bet size it
  never uses, and not optimal otherwise. The grades and the mix shown beside
  them are worded as the solver's view rather than as right and wrong, since
  the engine only approximates equilibrium. The grade stays on the learner's seat
  until the table clears for the next hand, and the action panel shows it
  whenever the learner is waiting, in place of the waiting message, but not
  while they decide. Nothing about the engine's view reaches the learner
  before they act.
- **The learner sees their odds of each final hand.** The learner's own seat
  view carries `riverOdds`: for each hand category, the chance that it is
  their best hand at the river, with the most frequent way to make it. The
  hand rankings dialog shows these in place of its generic examples. Only the
  learner's cards and the board count as known, since that is all they can
  see. Other tables never get odds: there they would help against real
  people. See [river odds](poker/README.md#river-odds).

The engine (`bot-engine.js`) runs as one child process answering JSON lines
(`BOT_ENGINE_PATH serve --blueprint BOT_BLUEPRINT_PATH`). A child process needs
no native build inside Node, and an engine crash cannot take the server down; a
separate service only pays off if the engine ever needs its own machine. Each
request describes the whole hand so far, built from the hand-history recorder,
so the engine keeps no table state and a crash loses nothing; it restarts with
growing delays. Until it reports ready, opening a table answers 503. Bot
identities and their avatars come from a fixed roster (`bot-roster.js`).

Two runtimes serve Deep CFR checkpoints over this protocol (and `noregrets`
remains compatible as a benchmark baseline):

- **Production Node.js server (`src/backend/deepcfr/serve.js`):** loads a
  compact `.dcp` strategy export (`deepcfr export`) directly in Node with
  `Float32Array` weights (zero Python or native dependencies). On heads-up and
  three-way river decisions (when all entrants enter the river with chips), it
  estimates river-entry ranges by geometrically blending a compact distilled
  blueprint likelihood network with hand-strength/draw heuristics, then refines
  the blueprint's raw action distribution with a 1,081-combo DCFR subgame solve
  anchored via piKL regularization (`source: "search"`), exact heads-up and
  using first-order opponent card removal in three-way pots (enumerating all
  1,081 combos per player while approximating joint opponent-vs-opponent card
  removal), injecting any observed off-tree river bet sizes into the subgame
  tree. On heads-up turn decisions, it similarly blends the distilled range net
  with preflop/flop heuristics and solves the 1,128-combo turn subgame across
  texture-stratified river runouts with unified one-bet river continuation
  leaves whenever stacks remain behind (`source: "search"`); preflop, flop,
  multiway turns, and four-or-more-way rivers answer directly from the blueprint
  (`source: "blueprint"`).
- **Training PyTorch server ([`bot-trainer/`](../../bot-trainer/README.md)):**
  serves `.pt` checkpoints directly during training and evaluation.

The UI never calls the bots "GTO": preflop play differs from the lesson charts
because the bots train via self-play without rake rather than from the book's
raked charts.

## Avatars

Users store an avatar configuration in their settings. Broadcasts carry only a
content hash (`avatarRevision`), and clients fetch and cache the configuration
by revision. See [Avatars](../../doc/avatar.md).

## Logging

The server emits **canonical log lines**: one structured line at the end of
each unit of work, carrying all the context gathered along the way. A log is a
plain object made by `createLog(message)`. Code adds fields to `log.context`,
and `emitLog(log)` writes the line once, adding `durationMs`. One line per
unit makes filtering by table, player or hand trivial.

| Message          | One per           |
| ---------------- | ----------------- |
| `http_request`   | HTTP request      |
| `ws_action`      | WebSocket message |
| `timer_action`   | game tick         |
| `hand`           | poker hand        |
| `bot_action`     | bot decision      |
| `eviction_sweep` | eviction run      |

The hand log lives on `game.handLog` and spans many messages and ticks. One-off
events (connect, shutdown, recovery warnings) use plain `logger.info` or
`logger.warn`. Set `LOG_FORMAT=json` for structured output, as in production.
