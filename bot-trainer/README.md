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
- **Head-to-head & exploitability evaluation** — duplicate 6-max/short-handed/HU
  matches against scripted archetypes, concrete checkpoints, fresh trained
  attackers, and external engines over the shared JSON-lines protocol (with
  `../src/backend/learn-ranges.json` retained only for spot-level preflop
  diagnostics, not as an optimization target).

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

# 4. Evaluate vs scripted archetypes, multiway LBR, and preflop spot diagnostics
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

The deployed home-game blueprint (SHA-256 prefix `7e365461`) blends two
refinements of v7, 70% self-play and 30% training with loose calls and
varied bet sizes (`--mode home-game`). With Node search at 100 BB it beat
v7 by **3.69 BB/100** per seat over 4,000 paired deals (95% interval
+0.40 to +6.98). Keep the exact export because CUDA runs can differ even
with the same seed.

#### Testing a defense

Train one attacker against five frozen copies of the target. Use `attack`
so the attacker plays its own later streets. The older `response` mode
uses the target's policy for later actions and can miss weaknesses that
span multiple streets. During defense, the frozen attacker plays one seat
per hand, rotating across hands. The other five play the evolving strategy.

```bash
run=runs/exp1
refine_strategy() {
  .venv/bin/deepcfr refine --preflop-weight 1 --kl-weight 0.009 "$@"
}
refine_strategy --mode attack --checkpoint "$run/latest.pt" \
  --out "$run/attacker.pt" --traversals 3000000 --seed 991523
refine_strategy --mode defend --checkpoint "$run/latest.pt" \
  --adversary "$run/attacker.pt" --defense-weight 0.25 \
  --out "$run/defender.pt" --traversals 3600000 --seed 72613
```

**Test with fresh attackers.** Retrain one per target with equal budgets
and new seeds. For a quick check, run `eval-offtree` with the attacker
as `--blueprint` and the target as `--baseline`. Divide the `1v5` score in
mbb/hand by ten for BB/100. Lower attacker winnings indicate better
resistance. These tests cannot certify GTO.

The full update beat its training opponent but lost **49.48 BB/100** to
a fresh attacker at 100 BB. Blending 25% of the learned weights with 75%
of the deployed weights reduced losses under both seeds. Only seed 828791
was held out from defense training. The native simulator measured attacker
BB/100 on 120,000 paired deals per comparison with search disabled.

| Stacks    | Attacker seed | Home-game blueprint | 25% update |
| --------- | ------------: | ------------------: | ---------: |
| 100 BB    |        991523 |               29.02 |      18.70 |
| 100 BB    |        828791 |               22.94 |      17.87 |
| 20–200 BB |        991523 |               18.89 |      12.23 |
| 20–200 BB |        828791 |               16.48 |      11.80 |

**Keep the 25% update experimental** (SHA-256 prefix `d2a7f8f6`). On the
older `response` benchmark at 100 BB, attacker winnings fell from 12.94
to 11.08 BB/100, still above the goal of less than 5. With Node search,
the update scored +1.49 BB/100 per seat against the deployed model over
1,200 paired deals (95% interval −4.89 to +7.86). That result is
inconclusive.

#### Iterated equilibrium training (`equilibrium`)

Defending against one frozen attacker with a small fixed KL penalty causes
specialization (Rock-Paper-Scissors reversal), while pure on-policy self-play
leaves off-policy blind spots (such as over-folding to river jams).
`deepcfr equilibrium` resolves both by iterating **Variational KL-MMD PSRO**:

1. Train a fresh full-hand challenger (`--mode attack`) against the current
   defender and append it to a growing challenger league.
2. Defend against an adaptive minimax mixture of self-play and all prior
   challengers (`--mode defend` with repeatable `--adversary`,
   `--self-play-floor`, and a proximal KL trust region `--prox-weight` toward
   the pre-wave policy). Defense waves update logits with active-set uniform
   NeuRD against a floored anchor and milder deep-stack advantage scaling so
   collapsed actions (such as deep-stack flop check-raises, HU opens/isos, or
   marginal BB defenses) revive without vanishing softmax gradients; challengers
   and early heads-up warmup rounds (rounds 1–2, which start far from 6-max
   priors) keep standard variational KL-MMD. Evolving students roll out without
   tail pruning so newly revived low-probability actions visit their
   continuation subtrees, while frozen opponents keep production tail pruning. Wave opponent weights update
   online from native per-wave root payoffs, shifting mass back to self-play
   once challengers are neutralized so old challengers are not over-exploited.
3. Move the KL anchor forward to each round's averaged defender while gently
   increasing `kl_weight` and decaying `lr`. Both challenger and defense waves
   mix in continuous bet-size jitter (`--sizing-jitter-pct`, default `25`) so
   off-tree opens (such as 2 BB min-raises) and postflop sizings stay in
   distribution instead of drifting across rounds.

```bash
.venv/bin/deepcfr equilibrium \
  --checkpoint runs/qualification/balanced.pt \
  --out-dir runs/eq_r8 \
  --rounds 8 --seed 52000
```

An 8-round run from the deployed home-game blueprint (export SHA-256 prefix
`e9c3d129`, using disjoint training seeds) substantially reduced held-out
attacker winnings across all tested seeds and stack depths on 120,000 paired
deals without search:

| Benchmark                             | Home-game blueprint | 25% update | 8-round 6-max | 8-round 6-max + HU |
| ------------------------------------- | ------------------: | ---------: | ------------: | -----------------: |
| Fresh `attack` `991523`, 100 BB       |               29.02 |      18.70 |         10.70 |           **6.18** |
| Fresh `attack` `828791`, 100 BB       |               22.94 |      17.87 |         10.37 |           **2.68** |
| Fresh `attack` `314159`, 100 BB       |                   — |          — |          8.58 |           **7.45** |
| Fresh `attack` `991523`, 20–200 BB    |               18.89 |      12.23 |          6.53 |           **3.38** |
| Fresh `attack` `828791`, 20–200 BB    |               16.48 |      11.80 |          5.81 |           **3.09** |
| Fresh `attack` `314159`, 20–200 BB    |                   — |          — |          5.17 |           **4.10** |
| Legacy `response` `154529`, 100 BB    |               12.94 |      11.08 |      **2.66** |                  — |
| Legacy `response` `154529`, 20–200 BB |                8.98 |       9.15 |      **1.70** |                  — |

Head-to-head against the deployed home-game blueprint, the 8-round 6-max model
won **+10.70 ± 1.10 BB/100** at 100 BB and **+8.22 ± 0.91 BB/100** at 20–200 BB
without search (120,000 paired deals each), and **+10.51 ± 9.07 BB/100** per
seat with live Node turn and river search enabled (2,400 paired deals at
100 BB, 0 timeouts across 16,517 requests). Without any chart supervision,
Acevedo 100 BB preflop `mean_L1` improved from 0.314 to **0.282**, with
`BB_VS_BTN_OPEN` participation rising from 34.1% to **41.4%** and
`BB_VS_LJ_OPEN` from 14.4% to **21.4%**.

Adding the `dealt_players` table-size feature (zero-padded via
`deepcfr expand-checkpoint` when warm-starting older checkpoints) and running
per-format `equilibrium` (`--hu-attack-traversals`/`--hu-defend-traversals`
and optionally `--shorthanded-attack-traversals`/`--shorthanded-defend-traversals`)
trains independent 6-max, 3–5-handed, and heads-up challenger leagues with
separate opponent pools and warmed-up KL anchors (`--hu-kl-warmup`,
`--shorthanded-kl-warmup`):

- **10-round 6-max + HU** (export SHA-256 prefix `f21d7809`): held-out 6-max
  attacker mean **7.19 / 4.01 BB/100** (100 BB / 20–200 BB), fresh HU attacker
  `777001` cut from 572.02 to **18.04 / 26.50 BB/100** (−96.8%), 6-max H2H vs
  deployed **+12.08 / +7.48 BB/100**, Acevedo `mean_L1` **0.277**.
- **10-round 3-pool 2–6 player** (export SHA-256 prefix `1ada003d`): adds an
  independent 3–5-handed pool (keeping 6-max H2H tied with 6-max+HU at
  −0.41 ± 1.45 / +0.07 ± 1.15 and 6-max attacker mean **8.68 / 5.77**), cuts
  fresh short-handed attacker `555001` by 55–72% (**15.69 / 13.34** 5-max,
  **29.36 / 24.43** 4-max, **31.16 / 23.12** 3-max), and beats the deployed
  model across every table size without search (**+10.18** 6-max, **+11.02**
  5-max, **+17.48** 4-max, **+35.07** 3-max, **+62.80** HU at 100 BB) and with
  live Node turn+river search (**+36.58 ± 31.19** HU over 1,600 duplicate hands;
  **+26.32 ± 33.35** 6-max over 2,400 duplicate hands; Python ↔ Node parity
  `max_diff = 1e-6` across 2–6 seats).

- **10-round 3-pool 2–6 player, 5–200 BB** (export SHA-256 prefix `23b5c715`,
  using `--min-stack-bb 5 --max-stack-bb 200` in a single cumulative run so the
  challenger league is never reset): extends coverage to shallow Sit & Go / MTT
  stacks (5–20 BB fresh 3M attackers **1.82** 6-max, **1.50** 5-max, **2.66**
  4-max, **3.01** 3-max, and **18.38** HU — −65.8% vs `1ada003d`'s 53.75), beats
  `1ada003d` at 5–20 BB across every table size (**+1.50** to **+11.96 BB/100**),
  improves Acevedo 6-max 100 BB `mean_L1` to **0.283**, keeps deep-stack
  resistance strong (**10.75 / 7.85** 6-max, **42.50 / 35.16** HU `777001`),
  beats the deployed model across all 15 table-size × stack-depth cells without
  search (**+9.30 / +8.59 / +2.53** 6-max up to **+68.51 / +60.53 / +27.34** HU),
  and wins with live Node turn+river search (**+31.57 ± 11.16** HU 10 BB over
  3,200 hands; **+29.28 ± 30.16** HU 100 BB over 1,600 hands; Python ↔ Node
  parity `max_diff = 1e-6` across 2–6 seats and 5–100 BB).

- **10-round 3-pool NeuRD-hybrid 2–6 player, 5–200 BB** (export SHA-256 prefix
  `1fda7e71`, active-set uniform NeuRD + milder deep-stack regret scaling on
  3–6-player defense waves while keeping standard KL-MMD on HU defense and
  challengers): cuts fresh 3M attacker winnings by 27–44% vs `23b5c715` across
  2–5 players on 120,000 paired deals (**26.07 / 26.57 / 7.15** HU `777001`,
  **21.15 / 15.32 / 0.91** 3-max, **17.81 / 11.74 / 0.53** 4-max, and
  **11.78 / 8.48 / 0.15** 5-max at 100 / 20–200 / 5–20 BB; 6-max 3-seed mean
  **11.71 / 6.33 / 0.27** vs 9.00 / 5.71 / 0.18), improves 100 BB counterfactual
  `BB_VS_BTN_OPEN` postflop EV (+0.842 to **+1.100 BB** on defended hands and
  −0.188 to **+0.114 BB** on marginal calls over 1M deals), lifts `BB_VS_LJ_OPEN`
  participation from 20.0% to **33.3%** and pruned 100 BB flop check-raises from
  0.36% to **2.44%**, and passes live Node turn+river search verification
  (67,562 requests, 0 errors, Python ↔ Node parity `max_diff = 2.95e-6`).

- **10-round 3-pool full-NeuRD + sizing-jitter 2–6 player, 5–200 BB** (export
  SHA-256 prefix `a4e88a42`, adding 25% continuous bet-size jitter, per-deal
  randomized empty seat offsets, post-warmup HU NeuRD with unpruned student
  rollouts, and the 30 BB unopened preflop all-in cap): beats `1fda7e71` in
  direct symmetric H2H across every 100 BB and 20–200 BB format without search
  (120,000 paired deals/side: **+2.98 ± 2.35** / **+2.49 ± 1.81** 6-max,
  **+3.26 ± 2.70** / **+3.34 ± 1.95** 3–5-max, **+1.75 ± 1.58** /
  **+2.30 ± 1.44** HU; 5–20 BB −0.21 / +0.28 / −1.39), lowers fresh 3M unpruned
  HU attacker `777001` winnings across every stack depth (**66.57 / 57.01 /
  11.82** vs `1fda7e71`'s 69.20 / 62.61 / 18.23 BB/100; 3–5-max `555001`
  **21.35 / 15.24 / 1.36** vs 20.01 / 14.98 / 2.00; 6-max 3-seed mean
  **11.09 / 9.16 / 0.45** vs 10.17 / 6.74 / −0.25), improves Acevedo 6-max
  100 BB `mean_L1` from 0.417 to **0.329** (`top1` 79.5% → **83.9%**), lifts
  pruned 100 BB flop facing-bet raises from 1.80% to **8.81%**, fixes HU
  200 BB BB defense vs 2 BB opens (0.2% → **12.0%** fold; 100 BB 3.3% →
  **22.0%**) and BB iso-raises vs limps (0.1% → **11.6%** at 200 BB; 0.7% →
  **14.3%** at 100 BB), and passes live Node turn+river search verification
  (17,872 H2H requests across 800 HU and 1,200 6-max hands plus 1,000 Slumbot
  200 BB HUNL hands at **+27.67 ± 87.80** raw / **+27.20 ± 119.90**
  baseline-adjusted bb/100 vs `1fda7e71`'s −60.01 / −61.65, 0 errors, Python ↔
  Node parity `max_diff = 5.25e-6` across 2–6 seats and 5–200 BB).

- **RNaD `ActionSequenceTransformer` 2–6 player, 5–200 BB** (export SHA-256
  prefix `0b8d6816`, `rnad-v1-universal-0b8d6816.rnad`, 8.33 MB, `d_model=256`,
  `nhead=8`, `num_layers=4`): warm-start distilled from `a4e88a42` via
  `rnad-distill` (1,500 rounds, KL 1.325 → 0.0635 with unbiased scaled MSE
  values), then refined with 1,000 rounds (1.024M hands, 2,000 AdamW steps) of
  reservoir-free last-iterate RNaD (`--exploration-eps 0.04`,
  `--update-epochs 2`, `--eta 0.20`, `--anchor-ema 0.02`, centered unclipped
  NeuRD). Across 66,000 paired evaluation hands (seeds 42 and 777), it beats
  `a4e88a42` in HU (**+12.65 ± 10.7 BB/100**, 6k h) and 3-max
  (**+7.76 ± 10.3**, 9k h; 6-max −5.01 ± 8.5 over 18k h) and crushes the
  adversarial HU challenger `hu_challenger_r10` (**+56.64 ± 26.6 BB/100**, 3k h;
  scaling further to `r2000` orbited the Nash basin floor with flat losses
  `v_loss ≈ 0.019`). Against Slumbot (200 BB HUNL), pure zero-search
  `0b8d6816.rnad` scored **+26.55 ± 46.24** raw / **+24.73 ± 73.30**
  baseline-adjusted bb/100 over 2,000 hands (7,424 pure Transformer decisions).
  Live pure Node.js serving achieves exact Python ↔ Node parity (`max_diff =
0.00` across 120 multiway spots, 88.8 ms cold load, 8.14 ms median latency).

- **4-street nested ReBeL v4 search (`turn-cfv-net.bin` / `flop-cfv-net.bin` /
  `preflop-cfv-net.bin`, 492 KB / 492 KB / 991 KB, `compact_hidden=192`,
  `preflop_hidden=224`)**: replaces heuristic postflop range replay with exact
  ring-cached Bayesian DCFR+ range propagation across Preflop → Flop → Turn →
  River, removes the turn all-in 6-river arbitrage gap via exact `spr=0`
  48-river showdown targets (cutting turn all-in wMAE from 3.26% to **1.37%**
  pot across 1,500 exact `spr=0` spots, unseen flop on-policy wMAE from 3.22%
  to **2.80%**, and 200 BB preflop exploitability from 1.176 to **0.759
  BB/100** over 4 GPU ReBeL rounds: 6,859 turn, 6,255 flop, and 5,372 preflop
  PBSs), deepens HU postflop off-path raise trees and DCFR+ iterations, and
  replaces near-duplicate observed postflop bet sizes instead of splitting
  range mass. Against Slumbot (200 BB HUNL) paired with `0b8d6816.rnad`, the
  nested 4-street engine scores **+22.93 ± 44.08** raw / **+22.78 ± 36.67**
  baseline-adjusted bb/100 over 8,000 hands (SB +29.7, BB +15.9; every final
  street positive: preflop +11.2, flop +54.1, turn +4.5, river +12.4 bb/100
  adj), with the final `S1–S5 + ReBeL v4` configuration scoring **+31.23 ±
  94.56** raw / **+59.70 ± 83.64** baseline-adjusted over 2,000 hands (SB
  +43.3, BB +76.1; river +142.4 bb/100 adj) at 88–304 ms single-threaded warm
  postflop latency.

Test fresh attackers against the search-enabled strategy and reserve unseen
deals before any production rollout.

### Exporting a Blueprint

Export the Strategy Network from a `.pt` checkpoint to the compact `.dcp` binary
format served by Pluton Poker's zero-dependency Node.js engine:

```bash
# From bot-trainer/
.venv/bin/deepcfr export \
  --checkpoint runs/exp1/latest.pt \
  --out runs/exp1/model.dcp
```

`deepcfr rnad-export` takes the same options and writes an RNaD checkpoint as
`.rnad`, which that engine also serves.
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
  set of raise sizes per street (plus all-in, omitting unopened preflop
  open-shoves above 30 BB while keeping short-stack push/fold and all 3-bet+ or
  postflop jams) cuts branching factor sharply while preserving small,
  medium/large, and overbet leverage. Disallowing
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
  servers prune sub-threshold tail actions from blueprint strategies and
  renormalize surviving legal choices in lockstep.
- **Native C++ traversal & cross-runtime parity.** Pure Python tree stepping and
  feature encoding left the GPU idle; compiling the identical state machine and
  encoder into a C++17/OpenMP shared library saturates GPU inference batches
  while keeping Python as the reference for evaluator and feature parity tests.
  `rnad-train` and `rnad-distill` collect their 2-6 player rollouts on the same
  engine; `rnad-distill` lets RNaD start from a blueprint, not uniform play.
  Both fit values by squared error on returns scaled down from big blinds:
  payoffs are skewed, and a robust loss or tightly clipped advantages would
  pull rare big losses toward the median and favor losing actions.
  `rnad-train --exploration-eps` keeps rarely chosen actions sampled. V-trace
  corrects by the mixed policy that acted, but opponents are paid the KL of the
  unmixed policy: only that cancels its penalty and keeps the regularized game
  zero-sum. Those payments are fixed at rollout time, so targets and advantages
  are computed once, from the rollout-time policy, and every `--update-epochs`
  step fits them; recomputing the penalty alone would break the cancellation.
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
  home-game pools, a multiway LBR probe, fresh trained attackers, concrete
  checkpoint-vs-checkpoint matches, and head-to-head matches over the shared
  Pluton JSON-lines protocol.
- **No Acevedo preflop target.** Alignment to _Modern Poker Theory_ (Acevedo)
  6-max 100 BB charts is no longer tracked as a strength target or considered
  as a training prior. Acevedo's solver assumed 5% rake capped at \$3, whereas
  Pluton's home games are rake-free, where equilibrium preflop play is looser.
  Over 300,000 paired 100 BB 6-max deals (3.6M hands) holding postflop fixed to
  the `23b5c715` blueprint, the production engine already matched or edged out
  a full 53-chart Acevedo-preflop hybrid (`+0.70 ± 0.70 BB/100` with exact
  Acevedo sizes; `+0.43 ± 0.66 BB/100` with abstract sizes), winning in every
  non-BB position (`LJ` through `SB`). Optimizing toward those charts would
  introduce 5%-rake bias; if rake-aware play is ever wanted, rake should be
  modeled explicitly as a game parameter and input feature.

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
