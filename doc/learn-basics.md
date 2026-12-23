# Poker basics

The basics chapters under `/learn` take a complete beginner to the point where
they can sit at a No-Limit Hold'em table, the way a video game tutorial walks
a new player through the motions before the first real match. The preflop
trainer and Play vs bots follow as the path's advanced stages.

## The path

- **Every chapter is open.** A visitor from search can start anywhere. The
  path marks finished chapters and suggests the first unfinished one instead
  of locking the rest.
- **Chapters are short**, a few minutes each, so a beginner finishes the
  basics in one sitting.
- **In beta, only `/learn` links to the chapters**, besides their help
  articles. Prompts for new players come once the path has proven itself.

## A chapter is a scripted hand

A chapter plays one or more hands at the same table the live game uses, with
the same action panel. What learners touch is what they will touch in a real
game. Each step either explains something, asks for a table action, or asks a
question answered with buttons under the table.

- **Wrong moves are explained, then retried.** Any legal action is accepted
  as input. If it is not the expected one, the coach says what it would have
  done and the step stays open. The script does not branch: a tutorial
  teaches one thing at a time, and branching would multiply the scripts to
  write and test.
- **Other players act one at a time between steps**, so the learner sees what
  happened before the coach explains it.
- **A right answer changes the table**, not only the coach's line. A pot whose
  winner was picked is won and paid out before the next one is asked about.
- **The coach points at what it is talking about.** The server names the
  subject by role, and the browser gives that element the gold border of
  winning cards and dims the rest. Cards the coach talks about are never
  dimmed. When the learner must act, everything the decision is made from
  stays lit, and the button the coach asks for takes the border. A question
  marks nothing, as that would give the answer away.
- **As few seats as the concept needs, but not heads-up when order matters.**
  Heads-up, both players post a blind and the button acts first before the
  flop and last after it, which makes a first hand harder to follow. Only the
  hand rankings, which are about showdowns alone, seat just two players.

### Server authority

- **The script lives on the server**, like the preflop trainer's answers. A
  step never includes the expected answer or the cards still to come.
- **The API is stateless apart from progress.** The step index travels in the
  URL, so a reload resumes at the same step, and no game, timer or WebSocket
  is involved.
- **Snapshots come from the real engine**, run over a stacked deck and the
  script's actions. Pots, minimum raises and winners in a lesson are therefore
  the same as in a real game, and an engine change cannot make a lesson teach
  a wrong rule without its tests failing. The engine also decides which
  answers are right. Snapshots are built once at startup, as chapters never
  change while the server runs.

## The coach

**Charon**, named after Pluto's largest moon, keeps the learner company the way
the moon does Pluto. Charon sits at the table as the learner's opponent and
talks in a speech bubble like a seat's chat bubble, so the learner meets the
coach the way they will meet every opponent. The other opponents are bots from
the Play vs bots roster, so the faces a learner meets here are the ones waiting
there.

Charon talks plainly and introduces a term, in bold, before using it. There is
no intro screen: the goal of the game is explained as the first hand is dealt.

## Progress

Every visitor has a session, guests included, so progress lives on the server
and survives signing up.

- A chapter counts as finished when the server accepts the answer to its last
  step. Progress can be faked by calling the API directly, which is harmless:
  the only person it fools is the learner.
- Sign-in merges a guest's progress into the account, and the earlier finish
  wins.
- Guest cleanup spares guests with progress. Crawlers never finish a chapter,
  so this does not keep their throwaway guests alive.

## Search

The chapters also bring search traffic. Crawlers see only titles and
descriptions of app pages, as there is no server rendering, so each chapter
has a companion help article for people who prefer to read. It carries the full
text and links into the chapter. Article and chapter titles differ, so they do
not compete for the same search.
