# Pluton Poker

Texas Hold'em for home games, played in the browser in real time: cash games,
Sit & Go and multi-table tournaments, hand histories and replays, pixel-art
avatars, and a preflop trainer. Live at [plutonpoker.com](https://plutonpoker.com).

This README is the entry point for humans and AI agents alike. It covers what
applies to the whole project: principles, architecture and conventions. Each
area explains its own design in a README next to its code (see
[Where things live](#where-things-live)).

## Quick start

Requires Node.js 26+ and Git LFS (UI catalog baselines are LFS files).

```bash
npm install            # also points Git at the shared hooks in .githooks/
cp .env.example .env
npm start              # http://localhost:3000, restarts on backend changes
```

Locally, sign-in emails are written to `EMAIL_SINK_DIR` as JSON files instead
of being sent through AWS SES. To play against bots, keep the server running,
run `npm run test:game` (`-- --help` lists table size and bot count) and open
the printed URL.

## Principles

Ordered by importance: when two conflict, the higher one wins. The
[review rules](scripts/review/rules.md) check those a linter cannot.

1. **Backend authority.** Every rule, timer and shuffle runs on the server.
   The browser sends intents and renders the view it receives, which never
   holds what its player should not see, such as opponents' cards. Clients
   cannot cheat, and the rules are testable without a browser.
2. **Pragmatic over perfect.** The simplest thing that works. Complexity
   costs more than hardware.
3. **Small vertical slices.** A change carries one thin piece of behavior
   through every layer it needs, tests and docs included. Each commit does
   one thing, reads in one sitting and leaves master deployable. Feedback
   comes sooner, and every change is easy to follow and to bisect.
4. **Single instance, vertical scaling.** One Node process keeps all live
   games in memory and stores data on its own disk. Without distributed
   state, whole classes of bugs and operational work never come up. A
   home-game site does not need a second machine: scale up, not out.
5. **Native first, no build step.** Platform APIs come before dependencies
   (`node:test`, `node:sqlite`, `crypto`). The code you read is the code that
   runs, with no toolchain in between. Only current Node and evergreen
   browsers are supported, so there are no polyfills.
6. **Illegal states are unrepresentable.** Model the domain in types so the
   checker rejects invalid combinations; see
   [Domain types](doc/domain-types.md).
7. **Validate at boundaries, trust internally.** HTTP bodies, WebSocket
   messages, files and database rows are validated where they enter, as a
   rule by [Zod](https://zod.dev) schemas that also define their types, so a
   check and its type cannot drift apart. Zod is worth a dependency because
   it replaces most hand-written validation; the bot engine runs without
   dependencies, so it checks its input by hand. Inside, types carry the
   guarantees, so values are not re-checked, and invalid state fails loudly
   instead of being ignored.
8. **Tests specify behavior and catch faults.** Tests exist to detect
   regressions and specify observable behavior, not to mirror the
   implementation. Test at the cheapest layer that can observe a behavior,
   assert only the effects the test specifies, mock only at system edges, and
   keep tests fast and concise without duplicating cases or assertions. A
   refactor that preserves behavior must keep tests passing. Unit test coverage
   aims at 100% as a floor and dead-code detector: a path with no behavior to
   test gets deleted instead of covered; see [test/README.md](test/README.md).
9. **Data and functions over classes.** State is plain objects, behavior is
   functions over them, and mutations happen in few places. Composition beats
   conditionals.
10. **Code explains itself.** A comment does not execute, so nothing notices
    when it drifts from the code. Intent goes in names and tests first; see
    [Documentation](#documentation).

## Architecture

```
Browser: Lit single-page app (src/frontend)
   │  HTTP: pages, assets, JSON APIs (sessions, settings, history, lessons)
   │  WebSocket: player intents up, per-player state down
   ▼
Node process (src/backend)
   ├── in memory: live games and tournaments, cached users, sign-in tokens
   ├── data/poker.db (SQLite): users and an index of who played where
   └── data/*.ohh, data/*.ots: hand histories and tournament summaries
```

A player action travels over the WebSocket. The server validates it, mutates
the game, builds a separate view for every connected player, and pushes those
views. A one-second server tick drives everything time-based: action clocks,
countdowns, blind levels and runouts. The one exception is a half-second pause
before each turn opens, so that fast players and bots can still be followed.
The browser holds no game logic beyond presentation, which is why reconnecting
or reloading always shows the correct state.

Hand history files are the system of record for play. They follow
[Open Hand History](https://hh-specs.handhistory.org/) and
[Open Tournament Summary](https://ts-specs.handhistory.org/), so the records
work with other poker tools and outlive this code. SQLite holds accounts and
lookup indices. A cash game, Sit & Go or bot table is also saved whole after
every hand, when it is evicted from memory after an hour idle, and at
shutdown, so a deploy does not end it: the next time someone connects, it is
loaded back.

### Where things live

| Path                                             | What                                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [src/backend](src/backend/README.md)             | Server, sessions, persistence, tournaments, lessons, bot tables, logging                                                                                      |
| [src/backend/poker](src/backend/poker/README.md) | Poker rules, game engine, hand history                                                                                                                        |
| [src/frontend](src/frontend/README.md)           | Lit UI: routing, table layout, styling                                                                                                                        |
| `src/shared`                                     | Imported by both sides: routes, stakes, tournament structure, avatar schema                                                                                   |
| [bot-trainer](bot-trainer/README.md)             | Python trainer for the Deep CFR bot engine                                                                                                                    |
| [test](test/README.md)                           | Test strategy and suites                                                                                                                                      |
| [test/ui-catalog](test/ui-catalog/README.md)     | Visual regression screenshots                                                                                                                                 |
| [doc](doc/)                                      | Cross-cutting topics: [avatars](doc/avatar.md), [preflop lessons](doc/learn.md), [domain types](doc/domain-types.md), [infrastructure](doc/infrastructure.md) |
| [scripts](scripts/)                              | Dev and ops tools                                                                                                                                             |
| `config/`, `terraform/`, `Dockerfile`            | Deployment; see [infrastructure](doc/infrastructure.md)                                                                                                       |

## Development

All commands are npm scripts in [package.json](package.json). The ones you
need daily:

```bash
npm start               # dev server with --watch
npm test                # backend + frontend unit tests
npm run test:e2e        # Playwright end-to-end tests, except the stress tests
npm run test:e2e:stress # the slow stress tests only
npm run fix             # Prettier + ESLint/Stylelint autofix
npm run fix:bot         # Ruff autofix, Ruff and clang-format formatting for bot-trainer
npm run validate        # path-scoped checks below; also the pre-commit hook
npm run validate:bot    # bot-trainer Python/C++ checks + duplication
npm run validate:all    # both web and bot-trainer checks unconditionally
```

`npm run validate` scopes checks to the changed project (web app, `bot-trainer`,
or both on a clean tree or shared-contract change). Web checks need Docker
running. The checks run before every commit, not just in CI, so a problem
never reaches master. A limit enforced on every commit cannot erode while it
waits to be "fixed later", and whatever a tool checks, review no longer has
to. A full run should take at most five minutes: the checks aim for as much
confidence as fits in that budget. Together they check:

- the size of the staged change, so each commit stays a small slice that can
  be reviewed in one sitting; lines that change only in whitespace, such as
  re-indented ones, and files marked `linguist-generated` in
  `.gitattributes` do not count;
- formatting (Prettier for the web app, Ruff for Python, clang-format for C++),
  so nobody spends attention on brackets, semicolons or spacing, and diffs
  show only behavior;
- linting (ESLint and Stylelint for JS and CSS, Ruff for Python), which
  rejects whole classes of bugs, and types, which prove statically what would
  otherwise need a runtime check or a test (principles 6 and 7) and keep wide
  refactors safe;
- function complexity (ESLint for JS, Ruff for Python, clang-tidy for C++) and
  file length, not counting blank and comment lines (ESLint for JS, a script
  for `bot-trainer`). Agents write the code, but people still review and
  maintain it, and nobody can properly review unbounded functions and nesting.
  Hitting a limit forces extracting named pieces, which is where intent
  belongs (principle 10);
- unused code and dependencies (Knip for JS, Vulture and deptry for Python) and
  duplication (jscpd). Dead code describes behavior that no longer exists, and
  refactors leave it behind. Duplicated logic drifts when only one copy gets a
  fix. Even now that code is nearly free to write, the right abstraction
  expresses the same behavior with fewer lines and conditionals;
- architectural rules (dependency-cruiser for JS: no cycles, no orphans, the
  frontend never imports the backend; import-linter for Python layers). They
  are the architecture written as code, so unlike a diagram they cannot drift.
  Clear layers keep behavior verifiable in isolation and new behavior easy to
  add, and the frontend rule enforces backend authority;
- strict C++17 compiler warnings and clang-tidy bug checks on the native
  traversal accelerator, whose tests also run under AddressSanitizer and
  UndefinedBehaviorSanitizer, so that `bot-trainer` meets the same bar as the
  web app;
- unit tests (`node:test`, web-test-runner, `pytest`), with backend, shared
  and `bot-trainer` coverage held at 100%, every e2e test except the stress
  tests, and the UI catalog in Docker. Unit tests miss the wiring of
  WebSocket, timers and rendering, and a visual regression raises no error, so
  only these prove a slice works through every layer and keep every commit
  deployable;
- the uncommitted changes against the
  [semantic review rules](scripts/review/rules.md), using the Codex CLI
  (`npm run review`), for what no tool can check. A failed review resumes its
  session on retry; a pass is reused while the worktree is unchanged
  (`REVIEW_FRESH=1` forces a new one).

CI runs the same checks except the size check and the review, with the UI
catalog running natively on Ubuntu instead of in Docker.

Type checking for JavaScript uses the TypeScript 7 native compiler
(`@typescript/native`); `bot-trainer` Python code is checked with Basedpyright.
The `typescript` dependency is an alias for TypeScript 6 because ESLint still
needs its compiler API. This follows Microsoft's
[side-by-side setup](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-6-0).

`npm run deps` regenerates the dependency graphs in `doc/deps-*.svg`.

## Conventions

### Code

- Prettier defaults; ES modules; `camelCase`; a file is named after its
  primary export; test directories mirror the source tree around public module
  boundaries rather than one file per internal helper.
- JavaScript carries JSDoc type annotations, checked by TypeScript.
- **Money is integer cents.** Amounts are `Cents` integers, so pots and splits
  have no floating-point error. Conversion to dollars happens only at the
  edges: UI formatting and the OHH/OTS files.

### Documentation

One set of docs serves humans and agents; `AGENTS.md` is a symlink to this
file.

- **Where intent goes.** Take the first of these that works:
  1. **Names.** Name variables and functions so the code says what it does.
     When a block seems to need a comment, extract it into a function named
     after what it does.
  2. **Tests.** Why a behavior exists and the cases it must handle belong in
     tests whose names state them. A test fails when the behavior drifts.
  3. **A comment**, for a local constraint that names and tests cannot
     express, typically one imposed from outside the code: a spec
     requirement, a browser quirk, a third-party limit. JSDoc type
     annotations do not count as comments: TypeScript checks them.
  4. **A README**, for a concern that spans several files: the one closest
     to the code it concerns.
- **Rationale, not specifics.** Explain structure and decisions. Do not
  restate what the code says: file listings, field lists and constants go
  stale.
- **Same commit.** A change that alters a documented decision, or makes a
  doc wrong, updates or deletes that doc in the same commit.
