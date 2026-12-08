# Tests

Tests exist to give confidence that a deploy works by maximizing **fault
detection**, **behavioral specification**, and **code coverage**, while
minimizing **coupling to implementation details**, **redundant assertions**,
**execution time**, **test code volume**, and **maintenance cost**.

- **Behavior over implementation.** Test through public module and component
  interfaces, not internal helpers or private `_` fields. Mocks appear only at
  system edges: email goes to a file sink, data goes to a temporary `DATA_DIR`,
  and the WebSocket is a real one. If a refactor that preserves behavior breaks
  a test, the test is wrong.
- **Strong, non-redundant assertions.** Never execute a path without asserting
  its observable effect, and assert exact values, state transitions, or errors
  rather than weak truthiness checks (`assert.ok` / `.to.exist`) when the
  outcome is known. Assert only what the test specifies: use strict deep
  equality on small, focused outputs, and check only the relevant slice on
  large views so adding an unrelated field does not break unrelated tests.
- **Coverage as a floor and dead-code detector.** Every code path should be
  covered by a test of the behavior it exists for; when no such behavior can be
  found, delete the path instead of covering it.
- **Fast and concise.** Pick the cheapest layer that can observe a behavior,
  use injected or fake clocks instead of real-time sleeps in unit and component
  tests, and collapse repeated input/output cases into table-driven loops or
  shared builders instead of copy-pasted tests.

## Layers

The layers trade speed for breadth, as in the
[test pyramid](https://martinfowler.com/bliki/TestPyramid.html): many fast unit
tests, fewer slow end-to-end tests. The goal is the most confidence a full
validation run can give in at most five minutes. Unit tests aim at 100%
coverage. Reaching that through end-to-end tests would be too slow, so their
coverage instead measures how much confidence the end-to-end suite gives.

Pick the cheapest layer that can observe the behavior.

| Layer        | Location                              | Runs                                                 | Use for                                                             |
| ------------ | ------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------- |
| Backend unit | `backend/` (mirrors `src`), `shared/` | `node:test`, `npm run test:backend`                  | Poker rules, calculations, routes, persistence, tournament policies |
| Frontend     | `frontend/`                           | web-test-runner in Chromium, `npm run test:frontend` | Component behavior and interaction, with `@open-wc/testing`         |
| End-to-end   | `e2e/`                                | Playwright against a real server, `npm run test:e2e` | Full user flows across browser, server and storage                  |
| UI catalog   | [`ui-catalog/`](ui-catalog/README.md) | Playwright screenshots                               | One baseline per distinct visual state                              |

- **Backend** tests set up game states directly, but check what the code
  produces: return values, the player view (`spectatorView` and `seatView` in
  `backend/poker/test-helpers.js`), recorded hands and responses. Game,
  tournament, and session fields are internal, so tests that read them break
  when their shapes change and miss what players see. Timing is checked by
  ticking the clock (`ticksUntilNextHandIsDue`, or `runClock` on mocked timers)
  rather than by reading counters or sleeping. To inspect intermediate steps,
  step through the dealing and showdown generators with `.next()`. Use strict
  equality (`node:assert/strict`), comparing small focused outputs with
  `deepEqual` and checking only the relevant slice on large views.
- **Backend coverage** must stay at 100% of lines, branches and functions in
  `src/backend` and `src/shared`: `npm run test:backend` fails below it, so the
  pre-commit hook and CI do too (`backend/c8.json`). An uncovered path either
  needs a test of the behavior it exists for or has none and goes. When a type
  cannot express what the code guarantees, a cast states it instead of a check
  no input can reach. `c8 ignore` is a last resort for code that cannot run in a
  test, with a comment saying why. c8 also records the Node processes a test
  starts, so the entry points (`index.js`, `deepcfr/serve.js`) are covered by
  starting them for real; only the files that hold only types are left out.
- **`bot-trainer` coverage** is held at 100% of Python lines and branches in
  `bot-trainer/pyproject.toml` (`pytest --cov`, including subprocesses via
  `patch = ["subprocess"]`). On CPU-only hosts without CUDA (such as CI),
  `bot-trainer/scripts/validate.sh` excludes only `# cuda-only` blocks while
  keeping the 100% threshold on every CPU-reachable path.
- **Frontend** tests load the real `app.css` (see `web-test-runner.config.js`),
  so layout-dependent behavior matches production. Query components through
  rendered output and accessible roles, labels, or text rather than private `_`
  properties or brittle internal CSS classes.
- **The bot engine** is a system edge. Tests use `test/fake-bot-engine.js`,
  which speaks the same protocol and always checks or calls; the e2e server
  runs it too. Changes to how requests are built should also be played
  against the real binary and a blueprint, which catches disagreements about
  the rules that the fake cannot.
- **UI catalog** cases set up states directly. Interactions belong in
  component or e2e tests, and poker calculations in backend tests.

## End-to-end

`playwright.config.js` starts two dedicated servers, one for the stress tests
and one for everything else, each with its own data directory under
`test-results/runtime-data/` and on a free port chosen for the run. A fixed port let a run reuse whatever server already listened there,
such as a UI catalog opened for browsing, so every run starts its own; the UI
catalog tests do the same. A running dev server is never affected.

- `e2e` (`npm run test:e2e`) runs every spec except the stress tests, in
  parallel. It uses a fixed `RNG_SEED`, so deals are deterministic: each table
  replays the seeded stream of its own, whatever else runs on the server.
  `smoke.spec.js` is scripted for the default seed and fails with any other.
- `stress` (`npm run test:e2e:stress`, `stress*.spec.js`) uses a new random
  seed on each run and prints it. Replay a failure with
  `STRESS_RNG_SEED=<seed>`.
- `coverage` checks the coverage collection itself and exists only while
  collecting it (see below).
- `TIMER_SPEED=10` runs the server's clocks ten times faster. Assert on durable
  state, such as the number of board cards, rather than on messages that may
  only last a few frames at that speed.
- `DEBUG_E2E=1` forwards page console output and errors.

The pre-commit hook (for web app changes and on a clean tree) and CI run `npm run test:e2e`. They leave out the stress
tests, which take several minutes; run them when you change game flow.

### Coverage

`npm run test:e2e:coverage` collects JavaScript and CSS usage from the browser
and the server. It measures the suite's reach, not a target. Browser coverage counters die with the document. Call
`checkpointCoverage(page)` before anything that replaces the document: `goto`,
`reload`, `goBack`, `goForward`, or an action that triggers a full navigation.
Call `stopCoverage(page)` before closing a recorded page early. The report
merges all saved segments. CSS coverage shows which rules matched during the
run. An uncovered rule may still be needed for an untested viewport or state.
