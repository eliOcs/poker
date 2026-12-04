# Semantic Review Rules

Review only violations introduced by the current changes. Inspect surrounding
code when needed to understand whether a state is invalid or expected. Report
only high-confidence findings and identify the changed line that introduced the
violation.

These rules cover the principles and conventions in the
[README](../../README.md) that need judgment. Whatever a linter, the type checker, Knip or dependency-cruiser can
check belongs there instead.

## backend-authority

Report frontend code that decides game rules or outcomes instead of rendering
the view the server sent: legal actions, bet limits, pot sizes, hand strength,
winners, turn timeouts, or randomness that affects play. Report backend code
that puts information into a player's view that the player should not see,
such as another player's hole cards before showdown, the deck or upcoming
board cards.

Do not report presentation derived from server state, such as formatting
amounts, animating a countdown toward a deadline the server sent, or moving a
slider within bounds the server sent. Do not report the frontend calling
`src/shared` functions: they run the same code the server runs.

## vertical-slices

Report changes that mix unrelated concerns, such as a refactor, rename or fix
the main change does not need. Report a behavior change missing a layer it
needs to work or to be verified, such as server behavior nothing calls, UI for
an action the server does not support, or no test that proves it. Report
placeholder or unfinished code left for a later change.

Do not report a refactor or fix the main change depends on. Do not report size
alone.

## native-first

Report a new dependency, or a build, transpile or bundling step, when a Node
built-in or a browser API already covers the need. Report polyfills or
compatibility code for runtimes older than current Node and evergreen
browsers.

## illegal-states-unrepresentable

Report types that admit combinations the domain rules forbid: optional fields
where a discriminated union would tie data to the state that requires it,
plain `string` or `number` where a literal union or an existing domain type
such as `Cents`, `Card`, `Rank` or `Suit` applies. Report casts, `any`,
`@ts-ignore`, `@ts-expect-error` or fallback defaults that silence a type
error instead of fixing the type.

Do not report `string` for free text, or a cast backed by a guarantee the
code establishes but the type checker cannot express, such as an index known
to be in range or a seat known to be occupied.

## validate-at-boundaries

Report data from outside the process used without being validated and
narrowed into domain types where it enters: HTTP bodies and query strings,
WebSocket messages, files, database rows, environment variables and bot
engine responses. Report checks deeper inside that repeat what the types
already guarantee, such as `typeof` checks, re-parsing, or fallbacks for
states the types rule out.

Do not report runtime checks of rules the types cannot express, such as card
uniqueness or frequency totals. Do not report the frontend using what this
server sent without validating it, or test tooling reading values its own
configuration set: boundaries are where data enters the server.

## no-silent-invalid-state

Report code that handles invalid or inconsistent state by silently returning,
returning `false` or `undefined`, continuing, or otherwise doing nothing.
Invalid state must fail visibly, normally by throwing an error.

Do not report ordinary control flow where the absent state is explicitly
expected and the return value has a defined, caller-observed meaning.
Do not report removing a check for a state that no code path can produce: a
path with no behavior to test is deleted (principle 8).

## data-and-functions

Report new code that mutates shared state, such as a game, tournament or
session, outside the functions that already own that mutation. Report a new
branch on a kind or mode that repeats a conditional found elsewhere, when a
lookup or composed functions would remove the repetition.

## money-in-cents

Report money held or computed as dollars or fractions inside the code:
floating-point amounts, divisions without explicit rounding to whole cents,
or conversion to dollars anywhere other than UI formatting and reading or
writing OHH and OTS files.

Do not report numbers that are not money, such as ratios, percentages or
big-blind counts.

## open-record-formats

Report play records stored outside OHH and OTS files, such as hand or
tournament results written to SQLite beyond lookup indices, or to new ad-hoc
files. Report OHH or OTS output that departs from the published specs in
field names, types or units.

## test-behavior

Report tests that mock internal modules instead of system edges, assert on
internals or call sequences instead of observable results, or would break
under a refactor that keeps behavior intact. Report test names that describe
the implementation instead of the behavior they prove.

Report backend tests that read the game object's fields to check a result
when the player view, a return value, a recorded hand or a response shows it
([test/README.md](../../test/README.md)).

Do not report tests that set up game, tournament or store state directly, nor
exact or whole-object equality on output. Do not report frontend tests that
query the rendered DOM, including elements, attributes and classes: the
rendered DOM is a component's public output, and the UI catalog covers how it
looks. Do not report UI catalog cases that set up state directly.

## comments-last-resort

Report new comments that restate what the code does, carry intent that a
clearer name or an extracted function could express, or explain a reason or
case that a test could prove. Report commented-out code. Report a comment
explaining a concern that spans several files, which belongs in the README
closest to that code.

Do not report JSDoc type annotations, tool directives, or comments explaining
a local constraint imposed from outside the code, such as a spec requirement,
a browser quirk or a third-party limit.

## docs-at-right-level

Report a change that alters an architectural decision described in a README
or in `doc/` without updating that document. Report documentation that
restates what the code already says, such as file listings, field lists or
constants.
