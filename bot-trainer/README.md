# Deep CFR & GPU-CFR 6-Max Poker Bot (`bot-trainer`)

Neural 6-handed No-Limit Hold'em AI with native variable-stack support, built on:

- **[Deep CFR (arXiv:1811.00164)](https://arxiv.org/abs/1811.00164)** — Brown,
  Lerer, Gross & Sandholm (ICML 2019): replaces tabular regret and strategy
  tables with card-embedding + residual MLP Advantage & Strategy networks
  trained over GPU reservoir buffers with Linear CFR weighting, eliminating card
  bucketing and generalizing across continuous stacks and off-tree bet sizes.
- **[GPU-CFR (arXiv:2609.11923)](https://arxiv.org/abs/2609.11923)** — Li &
  Huang (2026): static flat-array game compilation, depth-level batched passes,
  static chance folding, dual-lane reach buffers, and **CUDA Graph Replay**.
  Used both for an exact GPU-CFR+ verification oracle on Leduc Hold'em and for
  CUDA-graphed neural SGD steps.
- **_Modern Poker Theory_ (Michael Acevedo)** — Pluton's extracted 6-max 100 BB
  GTO preflop charts (`../src/backend/learn-ranges.json`) serve as an automated
  preflop alignment benchmark alongside scripted-opponent evals and head-to-head
  matches against external engines over the shared JSON-lines protocol.

## Quick Start

Requires Python 3.12 via `uv`, `g++` (for the C++17/OpenMP native traversal
accelerator, enabled by default; `--no-native` opts out), `terraform` (for
validation and AWS Spot runs), and an NVIDIA CUDA GPU for training:

```bash
cd bot-trainer
uv sync --extra dev

# 1. Run static checks and tests (or `npm run validate:bot` from repo root, which also runs jscpd)
bash scripts/validate.sh
# Autofix lint findings and formatting (or `npm run fix:bot`)
bash scripts/fix.sh

# 2. Verify GPU-CFR exact Nash + Deep CFR convergence on Leduc Hold'em
.venv/bin/deepcfr leduc-verify --device cuda

# 3. Train 6-max variable-stack NLHE Deep CFR on GPU (supports --auto-resume)
.venv/bin/deepcfr train --stack-mode variable --out-dir runs/exp1

# 4. Evaluate vs scripted archetypes, multiway LBR, and Acevedo preflop charts
.venv/bin/deepcfr eval --blueprint runs/exp1/latest.pt --deals 500 --verbose

# 5. Head-to-head duplicate 6-max arena against another Pluton-protocol engine
.venv/bin/deepcfr vs-engine \
  --blueprint runs/exp1/latest.pt \
  --engine-bin <path/to/engine> \
  --engine-blueprint <path/to/blueprint> \
  --deals 500 --stack-mode fixed --baseline-engine
```

For multi-hour runs that exceed local VRAM, see
[terraform/README.md](terraform/README.md) to launch and tear down ephemeral AWS
Spot GPU training with S3 checkpoint storage and automated runtime caps.

### Refining a blueprint

Play and grading use the same strategy without opponent memory. A model
can beat its predecessor and still be easier to exploit, so we measure
what a trained opponent can win. Charts help diagnose specific spots.

`refine` compares legal actions on the same deal and learns from decisions
reached in play. A KL penalty limits drift from the input policy. The
output keeps the original advantage network and can be exported normally.

The home-game blueprint (`7e365461`) refined v7 by blending 70% self-play with
30% from training with loose calls and varied bet sizes (`--mode home-game`).
It beat v7 by **3.69 BB/100** per seat over 4,000 paired deals with Node
search enabled (95% interval +0.40 to +6.98). Keep the exact export used
in a match because CUDA runs can differ even with the same seed.

```bash
.venv/bin/deepcfr refine --mode home-game --checkpoint runs/exp1/latest.pt \
  --out runs/exp1/refined.pt --seed 42
```

Use `--mode response` to train an attacker with the target strategy frozen
for all continuations. Compare its winnings against five copies of the
target on fresh deals.

### Exporting a Blueprint

Export the Strategy Network from a `.pt` checkpoint to the compact `.dcp` binary
format served by Pluton Poker's zero-dependency Node.js engine:

```bash
# From bot-trainer/
.venv/bin/deepcfr export \
  --checkpoint runs/exp1/latest.pt \
  --out runs/exp1/model.dcp
```

Checkpoints and `.dcp` blueprints must match the current encoder feature layout;
earlier checkpoints trained against an older layout are rejected at load time.
See [`src/backend/deepcfr/README.md`](../src/backend/deepcfr/README.md) for
running the exported `.dcp` (or a `.pt` checkpoint) locally, and
[infrastructure](../doc/infrastructure.md) for uploading and deploying models to
production.

## Design Decisions

- **No card bucketing, variable stacks native.** Canonical suit-isomorphic card
  embeddings plus lossless hand/board structure, stack/SPR, and continuous
  betting-history features let a single neural network generalize across
  arbitrary stack depths and exact human bet sizes without a shadow tree.
- **Compact action tree & no non-SB open-limping.** Keeping a small Pluribus-style
  set of raise sizes per street (plus all-in) cuts branching factor sharply
  while preserving small, medium/large, and overbet leverage. Disallowing
  open-limps from non-SB seats (while keeping SB limping and over-limping vs a
  limper legal) avoids zero-rake open-limp equilibrium traps, speeds traversal,
  and improves preflop GTO alignment and big-blind defense. Training optionally
  mixes in open-limp deals and continuous bet-size jitter so the model stays
  in-distribution against limping and off-tree human sizings without bloating
  the inference tree.
- **Traversal variance reduction.** All-in runouts before the river use
  Rao-Blackwellized payoffs averaged over unseen boards. Multi-branch
  preflop→flop and turn→river chance averaging cuts regret variance, while
  reusing each deal across all six traverser seats amortizes evaluation and
  gives antithetic cross-seat variance reduction.
- **GPU-CFR for verification, Deep CFR for 6-max.** Compiling finite games into
  static depth-level GPU arrays with CUDA Graph Replay verifies exact Nash
  convergence on Leduc Hold'em; full 6-max NLHE uses batched external-sampling
  Deep CFR with GPU-resident reservoir buffers, iteration weighting, optional
  SD-CFR snapshot distillation, and CUDA-graphed BF16 updates. The advantage
  network is freshly re-initialized each iteration: warm-starting it degraded
  exact exploitability on Leduc.
- **Scale-invariant advantage normalization & stratified weighted reservoirs.**
  Dividing regrets by a deterministic pot-and-effective-stack infoset scale is
  unbiased under regret matching while preventing deep-stack preflop gradients
  from vanishing across wide stack ranges. Infoset-stratified Horvitz-Thompson
  weighted reservoirs give rare preflop and multiway postflop spots protected
  capacity and minibatch share while evicting noisy early iterations
  proportionally to cumulative weight.
- **Inference-time tail pruning.** Neural softmax strategy heads carry
  low-probability noise tails on dominated actions; both the Python and Node.js
  servers prune sub-threshold tail actions and renormalize surviving legal
  choices in lockstep.
- **Native C++ traversal & cross-runtime parity.** Pure Python tree stepping and
  feature encoding left the GPU idle; compiling the identical state machine and
  encoder into a C++17/OpenMP shared library saturates GPU inference batches
  while keeping Python as the reference for evaluator and feature parity tests.
  The Python, C++, and production Node.js encoders share one feature-layout
  contract verified by cross-runtime serving parity tests. Production Node.js
  `.dcp` inference and real-time river/turn subgame refinement live in
  [`src/backend/deepcfr/README.md`](../src/backend/deepcfr/README.md).
- **Scaling limit of vanilla external-sampling Deep CFR.** Scaling network
  width, reservoir size, and training iterations well past the current
  production blueprint produced statistically tied head-to-head play and
  retained the same preflop BB over-folding leak (and SD-CFR distillation did
  not beat the standard strategy network). Further blueprint strength gains
  require algorithmic improvements rather than larger networks.
- **Measurement discipline.** Runs are evaluated with duplicate deals against
  scripted recreational archetypes, unrestricted concrete-action off-tree
  home-game pools, a multiway LBR probe, Acevedo's 6-max preflop charts,
  concrete checkpoint-vs-checkpoint matches, and head-to-head matches over the
  shared Pluton JSON-lines protocol.

## Validation & Testing

`bot-trainer` meets the same static-analysis and coverage bar as the web app
(`bash scripts/validate.sh`, or `npm run validate:bot` from the repo root to
include `jscpd` duplication checks and Prettier formatting on Markdown docs):

- **Python**: Ruff (formatting, linting, complexity), Basedpyright (type
  checking), Vulture and deptry (dead code and unused dependencies),
  import-linter (exhaustive layer boundaries), orphan-module checks, and
  file-length limits.
- **C++**: `clang-format`, `clang-tidy`, strict C++17 warnings (`-Werror`), and
  native tests under AddressSanitizer and UndefinedBehaviorSanitizer.
- **Shell & Terraform**: `shellcheck` on helper and worker scripts, and
  `terraform fmt -check` and `terraform validate` on `terraform/`.
- **Coverage**: `pytest --cov` enforces 100% Python line and branch coverage
  (including subprocesses via `patch = ["subprocess"]`), and `gcov` enforces
  100% C++ line and function coverage on `src/deepcfr/native/`. On CPU-only
  hosts without CUDA (such as CI), `scripts/validate.sh` excludes only
  `# cuda-only` blocks while holding 100% coverage on every CPU-reachable path.
