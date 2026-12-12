# Semantic Review Rules

These rules cover the principles and conventions in the
[README](../../README.md) that need judgment; whatever a linter, type checker,
dead-code detector or architecture checker can check belongs there instead. Inspect
surrounding code to tell whether a state is invalid, expected or unreachable.

## backend-authority

Report frontend code that decides game rules or outcomes instead of rendering
the server's view: legal actions, bet limits, pots, hand strength, winners,
timeouts or randomness that affects play. Report backend code that shows a
player what they should not see, such as another player's hole cards before
showdown, the deck or upcoming board cards.

Do not report presentation of server state, such as formatting amounts,
counting down to a deadline the server sent or bounding a slider by limits it
sent, nor frontend calls to `src/shared`, which the server runs too.

## pragmatic-over-perfect

Report abstractions, options or generality no current caller needs, and
optimizations without a measured need. Do not report functions extracted to
name a step or meet complexity limits.

## vertical-slices

Report changes that mix unrelated concerns, such as a refactor, rename or fix
the main change does not need. Report a behavior change that also restructures
existing code, such as moving, renaming or reshaping it: that tidying belongs
in an earlier commit that changes no behavior. Report a behavior change missing
a layer it needs to work or to be verified, such as server behavior nothing
calls or UI for an action the server does not support. Report placeholder or
unfinished code.

Do not report a fix the main change depends on, nor size alone.
Tests for existing behavior together with deleting paths nothing reaches and
casting where a guard covered an impossible state are one change: closing a
coverage gap.

## single-instance

Report state or coordination beyond one process and its own disk, such as an
external cache, queue or database service.

## native-first

Report a new dependency, or a build, transpile or bundling step, when a Node
built-in or browser API covers the need, and polyfills or compatibility code
for runtimes older than current Node and evergreen browsers.

## illegal-states-unrepresentable

Report types that admit combinations the domain forbids: optional fields where
a discriminated union would tie data to its state, or plain `string` or
`number` where a literal union or a domain type such as `Cents` or `Card`
applies. Report casts, `any`, `@ts-ignore`, `@ts-expect-error` or fallback
defaults that silence a type error instead of fixing the type.

Do not report `string` for free text, or a cast backed by a guarantee the code
establishes but the checker cannot express, such as an index known to be in
range or a state no code path produces.

## validate-at-boundaries

Report data from outside the process (HTTP, WebSocket, files, database rows,
environment variables, bot engine responses) used without being validated into
domain types where it enters. Report checks inside that repeat what the types
guarantee. Report invalid state handled by silently returning, returning
`false` or `undefined`, or continuing: it must fail visibly, normally by
throwing.

Do not report runtime checks of rules types cannot express, such as card
uniqueness; the frontend trusting what this server sent; test tooling reading
its own configuration; control flow where the absent state is expected and the
return value tells the caller so; or removing a check for a state no code path
produces.

## tested-behavior

Report a new or changed code path that no test exercises, or a test that
executes a path without asserting its observable effect. Report weak existence
or truthiness assertions (such as `assert.ok(x)`, `.to.exist`, or
`length > 0`) when the exact value, state transition, or error is known, and
tests that recompute expected values using duplicated production logic instead
of concrete expectations. Report a test that builds a state no code path
produces just to cover its guard: delete the guard instead. Report a coverage
exclusion (`c8 ignore`, `# cuda-only`, `pragma: no cover`) on a path a test
could reach, or without a comment saying why none can.

Report tests that mock internal modules instead of system edges, assert on
internal state or call sequences instead of observable results, or are named or
structured around internal helpers instead of caller-visible behavior. Report
backend tests that read internal game, tournament, or session fields when a
player view, return value, recorded hand, or response shows the result, and
frontend tests that read or mutate private `_` properties or rely on internal
DOM classes when accessible roles, labels, or visible text identify the output.

Report redundant assertions (such as asserting existence right before asserting
fields on the same value, or re-asserting unrelated default fields another test
owns), duplicate test cases covering the same equivalence class or re-testing
unit-level logic at a slower browser or e2e layer, copy-pasted test bodies that
belong in a table-driven loop, and real-time waits or sleeps in unit or
component tests where injected or fake clocks apply.

Do not report tests that set up state directly, strict deep equality on a
focused output object, distinct boundary cases that each catch a different bug,
an e2e test verifying wiring whose rules are also unit-tested in isolation, or
frontend tests that query the rendered DOM, a component's public output.

## data-and-functions

Report shared state, such as a game, tournament or session, mutated outside
the functions that own that mutation. Report a branch on a kind or mode that
repeats a conditional found elsewhere, when a lookup or composed functions
would remove the repetition.

## comments-last-resort

Report comments that restate the code, carry intent a name or extracted
function could express, or explain a reason or case a test could prove; report
commented-out code, and comments on a concern spanning several files, which
belongs in the nearest README.

Do not report JSDoc types, tool directives, or comments on a constraint from
outside the code, such as a spec, a browser quirk, a third-party limit or why
no test can reach a coverage exclusion such as `c8 ignore` or `# cuda-only`.

## money-in-cents

Report money held as dollars or fractions: floating-point amounts, division
without rounding to whole cents, or conversion to dollars outside UI
formatting and OHH and OTS files. Do not report ratios, percentages or
big-blind counts.

## file-names

Report a new source file not named after its primary export, or a new test
outside the directory that mirrors the source area it tests (grouped around
public module boundaries rather than one file per internal helper).

## open-record-formats

Report play records kept outside OHH and OTS files, such as results in SQLite
beyond lookup indices or in new ad-hoc files, and OHH or OTS output that
departs from the specs.

## docs-at-right-level

Report a change that alters a documented decision, or makes a README or a file
in `doc/` wrong, without updating it. Report docs that restate the code, such
as file listings, field lists or constants, and one area's design written into
the root README instead of the README next to its code.
