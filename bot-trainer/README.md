# Deep CFR & GPU-CFR 6-Max Poker Bot (`bot-trainer`)

Neural 6-handed No-Limit Hold'em AI with native variable stack support (20–200+ BB),
built on:

- **[Deep CFR (arXiv:1811.00164)](https://arxiv.org/abs/1811.00164)** — Brown, Lerer, Gross & Sandholm (ICML 2019): replaces tabular regret and strategy tables with card-embedding + residual MLP Advantage & Strategy networks trained over GPU reservoir buffers with Linear CFR weighting, eliminating card bucketing and generalizing across continuous stacks and arbitrary off-tree bet sizes.
- **[GPU-CFR (arXiv:2609.11923)](https://arxiv.org/abs/2609.11923)** — Li & Huang (2026): static flat-array game compilation, depth-level batched passes, static chance folding, dual-lane reach buffers, and **CUDA Graph Replay**. Used both for an exact GPU-CFR+ verification oracle on Leduc Hold'em and for CUDA-graphed neural SGD steps on the RTX 3060 Ti.
- **_Modern Poker Theory_ (Michael Acevedo)** — Pluton's extracted 6-max 100 BB GTO preflop charts (`../src/backend/learn-ranges.json`) serve as an automated preflop alignment benchmark alongside recreational-player evals and head-to-head matches against `noregrets`.

## Quick Start

Requires Python 3.12 via `uv` and an NVIDIA CUDA GPU for training (inference runs on CPU in <1 ms):

```bash
cd bot-trainer
uv sync --extra dev

# 1. Run static checks and the test suite (or `npm run validate:bot` from repo root)
bash scripts/validate.sh
# Autofix lint findings and formatting (or `npm run fix:bot`)
bash scripts/fix.sh

# 2. Verify GPU-CFR (2609.11923) exact Nash + Deep CFR (1811.00164) convergence on Leduc
.venv/bin/deepcfr leduc-verify --device cuda

# 3. Train 6-max variable-stack NLHE Deep CFR on GPU (supports --auto-resume & --save-state-every)
.venv/bin/deepcfr train \
  --iters 50 --traversals 2048 --traversal-batch 512 \
  --adv-steps 1000 --strat-steps 2500 --batch-size 2048 \
  --stack-mode variable --out-dir runs/exp1

# 4. Evaluate vs recreational archetypes, multiway LBR, and Acevedo preflop charts
.venv/bin/deepcfr eval --blueprint runs/exp1/latest.pt --deals 500 --verbose

# 5. Head-to-head duplicate 6-max arena against noregrets
.venv/bin/deepcfr vs-engine \
  --blueprint runs/exp1/latest.pt \
  --engine-bin /home/elio/work/poker/data/engine/noregrets \
  --engine-blueprint /home/elio/work/noregrets/runs/it-800m-r.nrc \
  --deals 500 --stack-mode fixed --baseline-engine
```

For multi-hour runs that exceed local 8 GB VRAM, see
[terraform/README.md](terraform/README.md) to launch and tear down ephemeral AWS
Spot GPU training with S3 checkpoint storage and automated cost protection.

### Exporting & Deploying to Production

Export the Strategy Network from a compatible `.pt` checkpoint to the compact `.dcp` binary format (~6–19 MB float32 depending on width/depth) served directly by Pluton Poker's zero-dependency Node.js engine (`src/backend/deepcfr/serve.js`). Checkpoints and `.dcp` blueprints must match the current encoder feature layout; earlier checkpoints trained against an older feature layout are rejected at load time.

```bash
# 1. Export strategy weights
.venv/bin/deepcfr export \
  --checkpoint runs/v7_512x8_500/ckpt_iter_0500.pt \
  --out runs/v7_512x8_500/deepcfr-v7.dcp

# 2. Test locally with the pure Node.js server
BOT_ENGINE_PATH=./src/backend/deepcfr/serve.js \
BOT_BLUEPRINT_PATH=./bot-trainer/runs/v7_512x8_500/deepcfr-v7.dcp \
npm start

# 3. Upload to production EBS volume and deploy
npm run upload:blueprint -- bot-trainer/runs/v7_512x8_500/deepcfr-v7.dcp
```

During training, you can also serve `.pt` checkpoints directly without exporting via `BOT_ENGINE_PATH="./bot-trainer/bin/deepcfr-serve"`.

## Design Decisions

- **No card bucketing, variable stacks native.** Canonical suit-isomorphic card
  embeddings plus lossless hand/board structure (including exact 169-hand HU and
  6-max preflop equities, postflop showdown strength percentiles, multiway
  strength scaling, board-danger/blocker indicators, and preflop/last aggressor
  flags), stack/SPR, and continuous betting-history features let a single neural
  network generalize across arbitrary stack depths and exact human bet sizes
  without a shadow tree.
- **Pluribus-style compact 3-size action tree & no non-SB open-limping.**
  Keeping 2–3 distinct raise sizes per street (plus all-in) cuts branching
  factor in half compared to 5-size trees while preserving small, medium/large,
  and overbet leverage. Disallowing open-limps from non-SB seats (while keeping
  SB limping and over-limping vs a limper legal) removes the zero-rake
  open-limp equilibrium trap, speeds traversal, and dramatically improves
  preflop GTO alignment and big-blind defense. Training supports a configurable
  mix of open-limp deals (`--open-limp-pct`) and deal-level continuous bet-size
  jitter (`--sizing-jitter-pct`) so the model stays in-distribution against
  limping and off-tree human sizings without bloating the inference tree.
- **Rao-Blackwellized all-in payoffs & `Chance-2x` board averaging.**
  All-in runouts before the river average showdown outcomes over unseen boards
  (exact on the turn, multi-runout sampling earlier). Preflop→flop transitions
  (`--chance-branches 2`) and turn→river transitions (`--turn-chance-branches 2`)
  branch across two independent board runouts and average their counterfactual
  values, cutting regret variance while reusing each deal across all six
  traverser seats for amortized evaluation and antithetic cross-seat variance
  reduction.
- **GPU-CFR for verification, Deep CFR for 6-max.** Compiling finite games into
  static depth-level GPU arrays with CUDA Graph Replay verifies exact Nash
  convergence on Leduc Hold'em; full 6-max NLHE uses batched external-sampling
  Deep CFR with GPU-resident reservoir buffers, configurable iteration weighting,
  optional SD-CFR snapshot distillation (`--sdcfr-snapshot-every`), and
  CUDA-graphed BF16/fused-AdamW cosine-LR updates (with fresh advantage network
  initialization each iteration, verified on Leduc to outperform warm-starting).
- **Scale-invariant advantage normalization & stratified weighted reservoirs.**
  Dividing regrets by a deterministic pot-and-effective-stack infoset scale is
  unbiased and exact under regret matching while preventing deep-stack preflop
  gradients from vanishing across 15–400 BB stacks. Infoset-stratified
  Horvitz-Thompson weighted reservoirs give rare preflop spots protected
  capacity and minibatch share while evicting noisy early iterations
  proportionally to cumulative weight; opting into `--reservoir-strat v8`
  further isolates multiway postflop pots into their own protected bucket.
- **Inference-time tail pruning.** Neural softmax strategy heads carry low-probability
  noise tails on dominated actions; both the Python and Node.js servers prune
  sub-threshold tail actions and renormalize surviving legal choices in lockstep.
- **Native C++ traversal with batched GPU inference.** Pure Python tree stepping
  and feature encoding left the GPU idle; compiling the identical state machine
  and encoder into a C++17/OpenMP shared library drives large BF16 GPU waves at
  ~1M nodes/sec while keeping the Python implementation as a differential test
  reference. The Python, C++, and production JavaScript (`src/backend/deepcfr/`)
  encoders share the same feature layout contract, verified by cross-runtime
  parity tests so exported `.dcp` blueprint forward passes match identically in
  Node.js without Python or PyTorch. On heads-up and three-way river decisions,
  the production Node.js server additionally refines the raw blueprint
  probabilities with a fast 1,081-combo DCFR subgame solve anchored via piKL
  regularization (`source: "search"`), while the PyTorch server continues to
  serve the pure blueprint for training evaluation.
- **Measurement discipline.** Every training run is evaluated with duplicate
  deals against scripted recreational archetypes, unrestricted concrete-action
  off-tree home-game pools (`eval-offtree`), a multiway LBR probe, Acevedo's
  6-max preflop charts, GPU-batched concrete-action checkpoint-vs-checkpoint
  matches, and direct head-to-head matches over the shared Pluton JSON-lines
  protocol.

## Measured Benchmarks (RTX 3060 Ti 8 GB + Ryzen 5 7600)

### 1. Exact Verification on Leduc Hold'em

- **GPU-CFR (`arXiv:2609.11923`, 2,000 iters):**
  - Eager GPU: `537 it/s` (`3.72s`), exact exploitability `0.000075`, game value `-0.08565` (matches exact Nash).
  - CUDA Graph Replay (`steps_per_graph=50`): `1,251 it/s` (`1.60s`, **2.3x** faster incl. capture), exact exploitability `0.000088`.
- **Deep CFR (`arXiv:1811.00164`, 60 iters x 800 traversals, saturated 20k reservoir):**
  - Uniform reservoir + linear weighting: exact exploitability `0.3558`.
  - Weighted reservoir + `t^1.5 / t^2` weighting (fresh init): **`0.2611`** (**-27%** exploitability).
  - Warm-starting the advantage net hurt (`0.4180`), confirming fresh re-initialization.

### 2. C++17 + OpenMP Accelerator Speedup

- **Pure Python traversal:** `~9,500 nodes/sec`
- **C++17/OpenMP (`src/deepcfr/native`) + RTX 3060 Ti BF16:** **`1.18M–1.68M nodes/sec`** (**~125–170x faster**, verified against Python on 5,000 7-card hands & 250 full variable-stack hands).

### 3. 6-Max NLHE `v3_512x4_300` vs `native_v2` & `noregrets` (`it-800m-r.nrc`)

`v3_512x4_300` trained for `300` iterations x `12,288` traversals (`3.69M` traversals, `1.53B` nodes, `72.5 min` on RTX 3060 Ti, `hidden_dim=512`, `4` blocks, `4.0M` weighted GPU buffers, `max_nodes=384`, infoset regret normalization, BF16 AMP + fused AdamW):

| Metric | `noregrets` (`it-800m-r.nrc`) | `native_v2` (100 iters, `384x4`) | **`v3_512x4_300`** (300 iters, `512x4`) |
| --- | --- | --- | --- |
| Served artifact size | 1,303 MB | 6.36 MB (`.dcp`) | **10.91 MB** (`.dcp`, `2.06 ms/dec` in Node.js) |
| Variable stacks (20–200 BB) | No (100 BB mirror) | Native | **Native** |
| vs `station` / `maniac` / `mixed` | `+611` / — / `-741` | `+1432` / `+2909` / `+1534` | **`+7191`** / **`+2409`** / **`+1303`** mbb/h |
| vs `nit` / `tag_rec` | — / `-83 ± 1017` | `-58 ± 505` / `-263 ± 428` | **`+118 ± 314`** / **`+254 ± 413`** mbb/h |
| Multiway LBR probe (lower = better) | — | `-4411 ± 3632` | **`-5472 ± 3622`** mbb/h |
| Acevedo 100 BB `mean_L1` / `top1` / `jam` | — / — / `2.52%` | `0.784` / `60.1%` / `1.02%` | **`0.616`** / **`75.5%`** / **`0.09%`** |
| **H2H vs `native_v2` (variable, 12k hands)** | — | — | **`+373 ± 344`** (1v5) / **`-556 ± 360`** (5v1) |
| **H2H vs `native_v2` (100 BB, 12k hands)** | — | — | **`+67 ± 421`** (1v5) / **`-590 ± 425`** (5v1) |
| **H2H vs `noregrets` (100 BB, 3.6k hands)** | — | `+675` / `-599` | **`+220 ± 794`** (1v5) / **`-757 ± 831`** (5v1) |

### 4. 6-Max NLHE `v6_512x8_500` vs Live `v5_500`

`v6_512x8_500` trained for `500` iterations × `42,840` traversals (`21.42M` traversals, `~42.8M` flop-board rollouts via Dual-Board `Chance-2x`, `5.97B` nodes, `5h 15m` on RTX 3060 Ti, `512×8` ResNet, `220` features, Pluribus 3-size + no-open-limp tree, `t²/t²` weighting, `15–400 BB`, `strat_loss = 0.3462`):

| Metric | Live `v5_500` (`512×6`, 8% prune) | **`v6_512x8_500`** (`512×8`, 12% prune) |
| --- | --- | --- |
| Served artifact size / Node.js latency | `15.31 MB` / `2.98 ms/dec` | **`18.97 MB` / `3.61 ms/dec`** |
| Acevedo 100 BB `mean_L1` / `top1` / `jam` | `0.596` / `69.0%` / `0.54%` | **`0.312` (-48%) / `84.8%` (+15.8 pp) / `0.07%`** |
| `LJ` / `BTN` Acevedo `top1` | `87.3%` / `23.5%` | **`97.6%` / `93.7%`** (`BTN VPIP 42.3%` vs `43.5%`) |
| `BB vs BTN 2.5x` defend (`77/K9s/J9s/98s`) | `40/44/17/27%` | **`100/100/86/89%`** |
| Concrete H2H Fixed 100 BB (36k hands) | baseline | **`+59.6 ± 89.6 mbb/h`** (`1v5 +24.5`, `5v1 +94.7`) |
| Concrete H2H Variable 20–200 BB (36k hands) | baseline | **`+34.4 ± 75.7 mbb/h`** (`1v5 +15.3`, `5v1 +53.6`) |
| Paired vs `station` (6k hands) | `+2,110.8 mbb/h` | **`+3,821.7 mbb/h`** (`+1,711`) |

### 5. 6-Max NLHE `v7_512x8_500` & Node.js River Subgame Refinement

`v7_512x8_500` trained for `500` iterations × `42,840` traversals (`21.42M` traversals, `9.50B` nodes, `6h 25m` on RTX 3060 Ti, `512×8` ResNet, `220` features, `--sizing-jitter-pct 30`, `--open-limp-pct 20`, `--turn-chance-branches 2`, `--reservoir-strat v7`, `t²/t²` weighting, `15–400 BB`, `strat_loss = 0.3263`):

| Metric | `v6_512x8_500` | **`v7_512x8_500`** (`deepcfr-v7.dcp`) |
| --- | --- | --- |
| Served artifact size / Node.js latency | `18.97 MB` / `3.61 ms` | **`18.97 MB`** / **`4.22 ms`** blueprint (`21.95 ms` HU river search w/ distilled range net) |
| Strategy loss / Total nodes | `0.3462` / `5.97B` | **`0.3263`** / **`9.50B`** |
| Acevedo 100 BB `top1` / `mean_L1` | `84.8%` / `0.312` | **`86.3%`** (`LJ 96.1%`, `HJ 97.1%`, `CO 95.2%`) / `0.321` |
| Concrete `vs offtree_postflop` (6k hands) | `+67.1 ± 251.7` (`BB -143`) | **`+384.8 ± 194.6`** (`BB -5.1`, **`+318 mbb/h`**) |
| Concrete `vs offtree_preflop` (6k hands) | `+194.9 ± 253.7` (`BB -728`) | **`+358.0 ± 216.4`** (`BB -276`, **`BB +452 mbb/h`**) |
| Concrete `vs limp_trapper` (6k hands) | — (`BB -1,594` vs limps) | **`+620.3 ± 291.6`** (`BB +388.7`) |
| Concrete `vs donk_multiway` (6k hands) | — | **`+507.8 ± 281.8`** (`BB +542.1`) |
| Concrete `vs home_game_mix` (20–200 BB / 5–15 BB) | `+1,752` / — | **`+1,968.8 ± 450.9`** / **`+393.0 ± 137.8`** |
| Concrete H2H vs `v6` (24k var / 24k fixed) | baseline | **`+12.1 ± 80.5`** / `-29.0 ± 95.2` mbb/h |
| Node.js river refinement (exact duplicate river EV) | `+197 ± 124` mbb/river-hand vs pure `v6` (heuristic ranges) | HU: **`+407 ± 218` mbb/river-hand** vs pure `v7` (600 spots; `+446` vs 6 off-tree bots) and **`+180 ± 171`** on 500 non-`v7` pre-river spots (`+413` vs 6 off-tree bots). 3-way: **`+461 ± 306` mbb/3way-river** vs 2× `v7` (`+577` vs 6 off-tree bots) across 360 spots (`v7`, `donk_multiway`, `limp_trapper`) |
| Node.js HU turn refinement (exact turn+river EV) | — | **`+460.5 ± 366.8` mbb/turn-hand** (`66.2 ms/dec`) on top of `v7` + river search across 500 HU turn spots (`+266.4` on 250 `v7` spots, `+654.5` on 250 noisy/off-tree spots; `+129.8` vs calling station, `+96.7` vs tight nit) |

### 6. Scaling Plateau Experiment (`v9_768x8_600` on AWS `g6.2xlarge`)

To test whether `v7_512x8_500` was capacity- or compute-limited, we scaled up to `v9_768x8_600` (`768×8` ResNet = 2.25× parameters, `8M` reservoirs = 2.67× buffer, `600` iterations, `25.7M` traversals, `11.53B` nodes, `adv_steps=2400`, `strat_steps=16000`, `--reservoir-strat v8`, `strat_loss = 0.3494`, `sdcfr_loss = 0.3466`, exported `.dcp = 41.85 MB`):

- **Head-to-head vs `v7_512x8_500` (102,000 duplicate hands):** statistically tied across abstract variable (`-5.2 ± 71.2 mbb/h`, 36k hands), abstract fixed 100 BB (`-51.9 ± 84.8 mbb/h`, 36k hands), concrete fixed (`-28.4 ± 135.3`, 12k), concrete variable (`-9.5 ± 103.8`, 12k), and concrete short-stack 5–15 BB (`+12.4 ± 44.1`, 6k). SD-CFR distillation (`ckpt_iter_0600_sdcfr.pt`) trailed standard `ckpt_iter_0600.pt` on both Acevedo (`0.335` vs `0.318`) and concrete fixed H2H (`-136.3 ± 134.9 mbb/h`).
- **Off-tree pools & Acevedo 100 BB:** Acevedo `mean_L1 = 0.318` / `top1 = 85.2%` matched `v7` (`0.321` / `86.3%`), with the exact same dominant preflop leak — BB over-folding vs opens (`BB_VS_BTN_OPEN` VPIP `29.2%` vs `v7 34.2%` vs GTO `56.9%`; `BB_VS_LJ_OPEN` `12.7%` vs `v7 14.3%` vs GTO `28.7%`).
- **Decision & takeaway:** Kept `deepcfr-v7.dcp` (`18.97 MB`) in production. Pure network/buffer/iteration scaling has plateaued under vanilla External-Sampling Deep CFR; further gains require **algorithmic** improvements rather than larger blueprint networks.

### 7. Promising Algorithmic Follow-ups

1. **Variance reduction & adversarial training (VR-MCCFR / PSRO):** Adding baseline subtraction during external-sampling traversal (cutting OOP postflop regret variance that drives BB over-folding) and/or mixing adversarial exploiters into training opponents to close BB defense and flop leaks directly in the blueprint.
2. **Depth-limited flop or 3-way turn search:** Extending real-time subgame refinement beyond heads-up turn and 2–3-way river once blueprint preflop/flop value functions or faster native search primitives are available.
