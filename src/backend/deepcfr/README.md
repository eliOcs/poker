# Deep CFR Inference Engine

Pure Node.js inference server (`serve.js`) for exported Deep CFR strategy
networks (`.dcp`). It runs as a child process managed by the backend over JSON
lines (`BOT_ENGINE_PATH serve --blueprint BOT_BLUEPRINT_PATH`), using
`Float32Array` weights with no Python, PyTorch, or native build dependencies.
RNaD transformer policies (`.rnad`) load the same way, told apart by their file
header, and get the same subgame search and tail pruning.
Training and model export live in [`bot-trainer`](../../../bot-trainer/README.md);
production model storage and deployment live in
[infrastructure](../../../doc/infrastructure.md).

## Design

- **Zero dependencies, hand-validated boundary.** Unlike the rest of the
  backend, this server ships with no external dependencies, so incoming
  JSON-line requests are validated by hand where they enter rather than with
  Zod.
- **Cross-runtime feature parity.** The state machine and feature encoder mirror
  `bot-trainer`'s Python and C++ implementations, and inference-time tail
  pruning of blueprint outputs matches the Python server; cross-runtime parity
  tests verify that exported checkpoints produce matching blueprint strategies.
  Checkpoints trained against an older or incompatible feature layout are
  rejected at load time.
  RNaD models come in two layouts: cash games at six seats, and every game. A
  layout with nine seats but no prize money existed only during development. No
  model was exported with it, and the trainer widens its checkpoints to the
  full layout.
- **Six or nine seats.** A request lists six stacks for up to six players and
  nine for larger tables, with zeros for empty seats, because the blueprint
  trained on those two rings. Models that only learned six seats refuse the
  larger one.
  The blueprint plays the same hand differently depending on which seats are
  empty, so the engine first moves the empty ones to right after the big blind.
  At five-handed tables with 100 BB stacks, before every lone re-raise was
  solved, the re-raises that `scan-raises` finds won 3 BB/100 there, and 9 to 18
  with the seats elsewhere.
- **Tournaments are played for prize money.** A request may carry the prizes and
  the stacks at other tables. The blueprint reads what each player's chips are
  worth in prizes (Independent Chip Model). After the flop the searches below
  still solve for chips, which costs little: on 650 random tournament rivers, a perfect
  opponent wins 1.1% of the pot in prize money from the chip solution, and 2 to
  3% near the money. Leaving those streets to a blueprint let an attacker win 180
  BB/100 from it at 6-max 100 BB tables, and 2 once they were searched. Before the
  flop, where whole stacks go in, the last two players are solved for prizes. Two
  players dealt in are only searched while chips are worth about their face value.
- **Real-time subgame refinement.** Where solving is fast enough for live play,
  the server solves the current subgame directly via DCFR+ (`source: "search"`)
  and extracts the equilibrium strategy (falling back to regrets or the
  blueprint only on zero reach) instead of answering from the blueprint
  (`source: "blueprint"`). Search strategies skip the blueprint's tail pruning,
  because their low-probability actions are equilibrium mixing, not softmax
  noise. Turn and flop solves stop at the end of the street, so they only
  approximate equilibrium; see
  [what limits them](../../../bot-trainer/README.md#search-and-value-networks):
  - **Entry ranges** are the hands each player could hold when a street
    starts. While two players contest a pot, Bayes' rule on how each hand would
    have played a completed street gives the next street's entry ranges. The bot
    knows its own play: it remembers its decisions for every hand it could have
    held, and solves one again if a restart lost it. An opponent is only guessed
    at: the street is re-solved with its observed bet sizes, and the result
    averaged with the blueprint's play, copied in `postflop-play-net.rnad`. A
    square root then flattens the weights, because real opponents play like
    neither. On 672 flops of Pluribus and professionals, that predicted their
    cards better than either part alone. On twelve real flops, a perfect opponent
    wins 1.8 ± 0.4% of the pot less than when both players' hands were guessed
    from the flattened solve. The solves are ring-cached, so later decisions in
    a hand reuse them. With two players dealt in, preflop is solved the same way.
  - **A re-raised raiser** is solved the same way at bigger tables, once
    only it and the player who raised again are left. The solve starts from the
    hands that the blueprint would have brought there. Left to the blueprint, a
    nine-handed button folds 92% to the big blind's re-raise to 16.25 BB, so
    bluffing with any hand wins
    ([why training misses it](../../../bot-trainer/README.md)); solved, it folds
    68%. The solve ignores that a re-raiser should bluff less while players
    behind it can still act, which
    [cost nothing measurable](../../../bot-trainer/README.md) against our own
    re-raises. The blueprint keeps making the re-raises themselves, where solving
    won nothing. Hand guesses after the flop use the same solve.
  - **Near the money** the same solve counts prizes instead of chips. A flop is
    priced over the bets that usually still follow, because a chip lost later
    costs more than a chip won: counting only the pot before the flop made calls
    look good that lost 1 to 2 BB each. Here a player left alone against the
    opening raise is solved too, since the blueprint folds too much to big raises
    from the small blind. [What it gains](../../../bot-trainer/README.md).
  - **Preflop ranges with more players dealt in** come from
    `preflop-range-net.rnad`, a small copy of the blueprint's preflop play. The
    blueprint itself would take seconds to answer for all 169 starting hands. A
    bot trusts the copy for its own hand. For opponents it averages the copy with
    a second guess, hand-strength rules blended with an old blueprint's play
    (`river-range-net.bin`): on 1,184 hands of Pluribus and the professionals it
    faced, the average predicted their cards better than either part. That second
    guess also updates ranges for streets that three players contested.
    When both guesses still described replaced blueprints, a perfect opponent won
    9.9 ± 5.3% of the pot on twelve real flops, instead of 5.4 ± 1.4%, so
    [every new blueprint needs new copies](../../../bot-trainer/README.md#training-the-blueprint).
  - **Preflop search** runs on heads-up preflop decisions across the 169
    canonical hand classes, evaluating postflop continuation leaves with a
    zero-sum-exact counterfactual value network (`preflop-cfv-net.bin`),
    and caching solves in bounded ring buffers. One solve of the default tree
    per stack depth answers every decision and flop entry whose actions it
    contains. Any other line gets its own solve with the observed sizes, so
    default sizes should match the legal actions where that keeps the tree
    small.
  - **River search** runs on heads-up and three-way river decisions when all
    entrants enter with chips behind. It solves the exact river subgame with
    DCFR+ (exact heads-up; first-order opponent card removal three-way).
  - **Turn search** runs on heads-up turn decisions, injecting an optimized
    continuous bet size when checked to (scored by `turn-cfv-net.bin`) and
    evaluating river continuation leaves directly with co-adapted per-river
    16-bucket betting-premium DCFR+ on top of exact physical river showdowns,
    stratified 4-river sampling, and a 4-bin exact-checkdown control variate
    (`turn-river-pay115.js`, `turn-river-index.js`, `turn-river-cv.js`). All-in
    leaves use the same stratified showdowns and control variate without river
    betting. Completed-turn range inference uses `turn-cfv-net.bin` (32 DCFR+
    iterations) for fast, well-calibrated river entry ranges.
  - **Flop search** runs on heads-up flop decisions (and completed-flop range
    inference), injecting an optimized continuous bet size when checked to and
    evaluating turn+river continuation leaves with the per-combo `flop-cfv-net.bin`
    value network (64 DCFR+ iterations on live decisions, 32 on completed-flop
    range inference).
  - **Turn and flop value networks** (`turn-cfv-net.bin`, `flop-cfv-net.bin`)
    score continuous bet-size candidates when checked to and come in two binary
    versions, detected on load. Version 1 values hands by strength/draw
    cluster. Version 2 adds a per-combo term for the hand's own features and
    the share of the opponent's range it blocks, so hands in one cluster can
    differ. `bot-trainer` and Node check their version 2 values against one
    fixture (`combo-cfv-parity.json`).
  - **Observed off-tree bet sizes** on every postflop street replace the nearest
    default size when close to it, and otherwise join the tree as an extra
    size. Keeping two near-identical sizes would split the bettor's range
    between them, distorting later-street ranges and wasting solve time. The
    all-in is never replaced.
  - Multiway preflops, multiway flops/turns, and four-or-more-way rivers answer
    directly from the blueprint.

## Running locally

From the repository root, with an exported `.dcp` or `.rnad` blueprint:

```bash
BOT_ENGINE_PATH=./src/backend/deepcfr/serve.js \
BOT_BLUEPRINT_PATH=<path/to/model.dcp> \
npm start
```

During training, you can serve `.pt` checkpoints directly without exporting via
`BOT_ENGINE_PATH=./bot-trainer/bin/deepcfr-serve`.
