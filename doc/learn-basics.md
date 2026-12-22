# Poker basics (design draft)

> Draft for review on the `learn-basics` branch. Before merging, the chapter
> list and other specifics shrink to rationale, following the documentation
> conventions.

## Goal

A complete beginner can open `/learn`, play through a few short chapters and
come out able to sit at a No-Limit Hold'em table, the way a video game
tutorial walks a new player through the motions before the first real match.
The preflop trainer and Play vs bots stay as the path's advanced stages.

The chapters also bring search traffic: each has its own URL, and a text help
article on the same topic points readers into the interactive version.

## The learn path

`/learn` turns from two mode cards into one ordered path:

| #   | Stage                         | URL                       | Teaches                                                              |
| --- | ----------------------------- | ------------------------- | -------------------------------------------------------------------- |
| 1   | How a hand works              | `/learn/how-a-hand-works` | Hole cards, flop, turn, river, best five of seven, showdown          |
| 2   | Hand rankings                 | `/learn/hand-rankings`    | The ten ranks, kickers, ties and split pots                          |
| 3   | Blinds, positions and actions | `/learn/betting-basics`   | Button and blinds, order of action, check, bet, call, raise and fold |
| 4   | No-limit betting              | `/learn/no-limit-betting` | Minimum bet and raise, all-in, side pots                             |
| 5   | Preflop trainer _(advanced)_  | `/learn/preflop`          | Existing                                                             |
| 6   | Play vs bots _(advanced)_     | `/learn/bots`             | Existing                                                             |

URLs are flat, which keeps them short in search results. They can be grouped
later if the chapters outgrow one list. Every chapter is open: a visitor from
search can start anywhere. The path
shows a checkmark on finished chapters and highlights the first unfinished
one as _Next_. Chapters take a few minutes each, so a beginner finishes the
basics in one sitting.

While the section is in beta, nothing outside `/learn` links to it. Prompts
for new players (home page, first table) and a link from the in-game hand
rankings panel come later.

## A chapter is a scripted hand

A chapter plays one or more hands at the same table the live game uses: seats,
board, pot, and the action panel with its presets and slider. The coach talks
the learner through each moment. What learners touch is what they will touch
in a real game.

A chapter is a list of **steps**. Each step has a table snapshot, one coach
line, and one of these kinds:

- **say**: the coach explains something; the learner taps _Next_. After a
  _pick_ of a pot's winner, it can show that pot being won, like the end of a
  hand, so the table answers the learner and not only the coach's line. The
  pot is paid out before the next one is asked about.
- **act**: the learner must take a table action (for example "call", or
  "raise to at least 4 BB"). The action panel offers every legal action, not
  only the expected one.
- **pick**: the learner picks who wins a showdown, or _Split pot_, as the
  cards turn over and before the pot is awarded, and with an all-in player,
  who wins each side pot too; whose turn it is, on a table
  that hides its turn marker; the smallest raise allowed, among a few
  amounts; or the five of their seven cards that make their best hand. The
  engine decides what is right: the showdown's winner, the player the table
  waits for, its minimum raise, or any five as good as the best hand. All
  are picked with buttons under the table, one per player still in, amount
  or card, like the actions of a live hand; picked cards light up on the
  table too.
- **rankings**: the learner opens the hand rankings by tapping their hand's
  name under the board, where they can look them up at any table.

A script can also skip ahead: everyone still in checks, unseen, to a street
or the showdown, for a hand that is only about its showdown.

Other players' actions come between steps. Before a step, the learner watches
them one at a time, under the coach's last line, so they see what happened
before the coach explains it.

**The coach points at what it is talking about.** A step can name a focus,
such as your hole cards, the board, the pot, a seat or an action button. The
server names the focus by role, and the browser maps it to an element. That
element takes the gold border winning cards get at showdown, and the rest of
the table dims, except the learner's own cards when the focus is the board.
A line about a winning hand names no focus: the winning cards already have
the border. When the learner must act, their cards, the board and the
action panel stay lit instead, because a decision is made from the cards,
and the button the coach asks for takes the border: for a bet, first the
preset of its size. A _pick_ marks no button, as that would give the answer
away. The exact look gets refined in the UI catalog until it fits the
current theme.

**Wrong moves are explained, then retried.** In an _act_ or _pick_ step, any
legal answer is accepted as input. If it is not the expected one, the coach
says what it would have done ("Folding gives up the pot, and you've already
put a chip in. Try calling.") and the step stays open. Scripts write a line
for each likely wrong answer, and fall back to a generic one. A bet or raise
step names its size, and the coach says which preset button makes it; another
amount gets a generic correction, since sizing rules come in a later
chapter. The script does
not branch: a tutorial teaches one thing at a time, and branching would
multiply the scripts to write and test.

### Server authority

The script lives on the server, like the preflop trainer's answers:

- `GET /api/learn/chapters/:chapter/steps/:step` returns the snapshot, the
  coach line and the step kind. It never includes the expected answer or the
  cards still to come.
- `POST /api/learn/chapters/:chapter/steps/:step` checks an _act_ or _pick_
  answer and returns either the coach's correction or the next step.

The API is stateless apart from progress: the step index travels in the URL,
so a reload resumes at the step the browser is on, and no game, timer or
WebSocket is involved.

**Snapshots come from the real engine.** The server builds each chapter by
running the poker engine over a stacked deck and the script's actions, then
turning each moment into a player view (`player-view.js`). It plays what
the live table's tick would, dealing each street and running out the board
once everyone is all-in. Pots, side pots, minimum raises and legal bet ranges
in a lesson are therefore the same as in a real game, and an engine change cannot make a lesson teach a wrong rule
without its tests failing. Snapshots are built once at startup, as chapters
never change while the server runs.

Charon, the coach, is the learner's opponent. Further opponents are bots
from the existing roster, with their names and avatars, so the faces a learner
meets in the basics are the ones waiting in Play vs bots. Each chapter uses as
few seats as its concept needs. _How a hand works_ uses a full six-player
table even though it needs only two players in the hand: heads-up, both
players post a blind and the button acts first before the flop and last
after it, which makes a first hand harder to follow. _Hand rankings_ is
about showdowns only, so it seats just the learner and Charon, in the same
seats with the others left empty; skipping ahead covers Charon's call before
the flop too. _Blinds, positions and actions_ is about the whole table, so
there the bots play too, and each hand moves the button: the learner sits
first to act, then in the big blind, then on the button. _No-limit betting_
keeps the full table and gives each hand the stacks its lesson needs.

Amounts are shown in big blinds, like the preflop trainer, unless the _Table
amounts_ setting says otherwise.

## The coach

The coach is a character drawn with the avatar system, using a fixed
configuration defined in code the way the bots' avatars are. It sits at the
table and plays the hand against the learner, so the learner meets it the way
they will meet every opponent. Its lines appear in a speech bubble like a
seat's chat bubble, which stays up until the step changes. It sits at the top
of the table, so the bubble sits above the table and points down at it.

Proposal: **Charon**, named after Pluto's largest moon. It orbits the table
the way the moon orbits Pluto and keeps the learner company. It looks like a
friendly veteran dealer: an older face, a smile, a moustache and a shirt in the
table's accent color. It talks plainly, never uses jargon before
introducing it, and introduces a term in bold the first time it appears. The
exact look gets reviewed in the UI catalog.

There is no intro screen. The coach explains the goal of the game (win chips
by having the best hand, or by making everyone else fold) as the first hand of
chapter 1 is dealt.

## Progress

Every visitor already has a session, guests included, so progress lives on
the server and survives signing up.

- A `learn_progress` table holds `(player_id, chapter, completed_at)`. A
  chapter counts as finished when the server accepts the answer to its last
  step. Progress can be faked by calling the API directly, which is harmless:
  the only person it fools is the learner.
- **Sign-in merges progress** like the other per-player rows: the guest's rows
  move to the registered account, and the earlier completion time wins when
  both finished the same chapter.
- **Guest cleanup keeps learners.** Today a guest older than 30 days that no
  recorded hand lists is deleted. A guest with progress is not an orphan, so
  cleanup skips it. Crawlers never finish a chapter, so this does not keep
  their throwaway guests alive.
- `GET /api/learn/progress` returns the finished chapters for the path page.

## Search

- Each chapter gets a `page-meta.js` entry (title, description, link
  preview) and a sitemap entry. Titles aim at what beginners search for, for
  example "Poker hand rankings: learn them interactively".
- Each chapter has a companion help article written for people who prefer to
  read, which links into the chapter: "How to play Texas Hold'em", "Poker
  hand rankings", "Poker betting rules" and "No-limit Hold'em betting
  rules". Crawlers can only see titles and descriptions of app pages (there is
  no server rendering), so the articles carry the full text. Article and
  chapter titles differ, so they do not compete for the same search.
- An article ships in the commit after its chapter, so its link always leads
  to a working chapter.

## Delivery order

Each step is one or more small vertical slices on `learn-basics`, merged to
master when the path is worth showing:

1. **How a hand works**, end to end: the step engine, the chapter route and
   page, the coach at the table with focus highlighting, server progress with sign-in merge and cleanup, the
   path page with checkmarks, meta tags and sitemap.
2. Its help article, "How to play Texas Hold'em".
3. **Hand rankings** (adds _pick_ steps), then its article, "Poker hand
   rankings".
4. **Blinds, positions and actions**, then its article, "Poker betting
   rules".
5. **No-limit betting**, then its article, "No-limit Hold'em betting rules".
6. **Decision history** for the advanced stages: correct, close and wrong
   counts per mode (per situation for preflop) and a list of recent decisions
   that reopens each one's feedback. Both modes already grade decisions
   (`optimal`, `close`, `suboptimal`); this stores the grades per player, in
   the same progress store, and merges them on sign-in.
7. Out of beta: prompts for new players and a link from the hand rankings
   panel.
