# Deep CFR Inference Engine

Pure Node.js inference server (`serve.js`) for exported Deep CFR strategy
networks (`.dcp`). It runs as a child process managed by the backend over JSON
lines (`BOT_ENGINE_PATH serve --blueprint BOT_BLUEPRINT_PATH`), using
`Float32Array` weights with no Python, PyTorch, or native build dependencies.
Training and `.dcp` export live in [`bot-trainer`](../../../bot-trainer/README.md);
production model storage and deployment live in
[infrastructure](../../../doc/infrastructure.md).

## Design

- **Zero dependencies, hand-validated boundary.** Unlike the rest of the
  backend, this server ships with no external dependencies, so incoming
  JSON-line requests are validated by hand where they enter rather than with
  Zod.
- **Cross-runtime feature parity.** The state machine and feature encoder mirror
  `bot-trainer`'s Python and C++ implementations, and inference-time tail
  pruning matches the Python server; cross-runtime parity tests verify that
  exported checkpoints produce matching blueprint strategies. Checkpoints
  trained against an older or incompatible feature layout are rejected at load
  time.
- **Real-time subgame refinement.** Where solving is fast enough for live play,
  the server refines the blueprint's raw action distribution
  (`source: "search"`) instead of returning the blueprint directly
  (`source: "blueprint"`):
  - **Entry range estimation** geometrically blends a compact distilled
    blueprint likelihood network (`river-range-net.bin`) with
    hand-strength/draw heuristics so ranges remain calibrated after off-tree
    human play.
  - **River search** runs on heads-up and three-way river decisions when all
    entrants enter with chips behind. It solves the subgame with DCFR anchored
    to the blueprint via piKL regularization (exact heads-up; first-order
    opponent card removal three-way) and injects any observed off-tree river
    bet sizes into the tree.
  - **Turn search** runs on heads-up turn decisions, evaluating non-all-in
    river continuation leaves with a zero-sum-exact counterfactual value
    network (`turn-cfv-net.bin`, trained on exact 48-river PBS equilibria) and
    all-in leaves via texture-stratified river runouts.
  - **Flop search** runs on heads-up flop decisions, evaluating turn+river
    continuation and all-in leaves with a zero-sum-exact counterfactual value
    network (`flop-cfv-net.bin`, trained on 49-turn PBS equilibria).
  - Preflop, multiway flops/turns, and four-or-more-way rivers answer directly
    from the blueprint.

## Running locally

From the repository root, with an exported `.dcp` blueprint:

```bash
BOT_ENGINE_PATH=./src/backend/deepcfr/serve.js \
BOT_BLUEPRINT_PATH=<path/to/model.dcp> \
npm start
```

During training, you can serve `.pt` checkpoints directly without exporting via
`BOT_ENGINE_PATH=./bot-trainer/bin/deepcfr-serve`.
