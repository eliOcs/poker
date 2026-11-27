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

# 1. Run the test suite
.venv/bin/pytest -v

# 2. Verify GPU-CFR (2609.11923) exact Nash + Deep CFR (1811.00164) convergence on Leduc
.venv/bin/deepcfr leduc-verify --device cuda

# 3. Train 6-max variable-stack NLHE Deep CFR on GPU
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

### Exporting & Deploying to Production

Export the Strategy Network from a compatible `.pt` checkpoint to the compact `.dcp` binary format (~6–16 MB float32 depending on width/depth) served directly by Pluton Poker's zero-dependency Node.js engine (`src/backend/deepcfr/serve.js`). Checkpoints and `.dcp` blueprints must match the current encoder feature layout; earlier checkpoints trained against an older feature layout are rejected at load time.

```bash
# 1. Export strategy weights
.venv/bin/deepcfr export \
  --checkpoint runs/v5_512x6_600/ckpt_iter_0500.pt \
  --out runs/v5_512x6_600/deepcfr-v5.dcp

# 2. Test locally with the pure Node.js server
BOT_ENGINE_PATH=./src/backend/deepcfr/serve.js \
BOT_BLUEPRINT_PATH=./bot-trainer/runs/v5_512x6_600/deepcfr-v5.dcp \
npm start

# 3. Upload to production EBS volume and deploy
npm run upload:blueprint -- bot-trainer/runs/v5_512x6_600/deepcfr-v5.dcp
```

During training, you can also serve `.pt` checkpoints directly without exporting via `BOT_ENGINE_PATH="./bot-trainer/bin/deepcfr-serve"`.

## Design Decisions

- **No card bucketing, variable stacks native.** Canonical suit-isomorphic card
  embeddings plus lossless hand/board structure (including exact postflop
  showdown strength percentiles and board-danger/blocker indicators), stack/SPR,
  and continuous betting-history features let a single neural network generalize
  across arbitrary stack depths and exact human bet sizes without a shadow tree.
- **Rao-Blackwellized all-in payoffs.** When all remaining players are all-in
  before the river, the native traversal averages showdown outcomes over unseen
  board runouts (exact enumeration on the turn, multi-runout sampling earlier)
  to reduce advantage variance without biasing equilibrium regrets.
- **GPU-CFR for verification, Deep CFR for 6-max.** Compiling finite games into
  static depth-level GPU arrays with CUDA Graph Replay verifies exact Nash
  convergence on Leduc Hold'em; full 6-max NLHE uses batched external-sampling
  Deep CFR with GPU-resident reservoir buffers and CUDA-graphed BF16/fused-AdamW
  cosine-LR updates (with fresh advantage network initialization each iteration,
  verified on Leduc to outperform warm-starting).
- **Scale-invariant advantage normalization & stratified weighted reservoirs.**
  Dividing regrets by a deterministic pot-and-effective-stack infoset scale is
  unbiased and exact under regret matching while equalizing gradient variance
  across streets and 20–200 BB stack depths. Infoset-stratified Horvitz-Thompson
  weighted reservoirs give rare preflop spots dedicated capacity and minibatch
  share while evicting noisy early iterations proportionally to cumulative
  weight.
- **Inference-time tail pruning.** Neural softmax strategy heads carry low-probability
  noise tails on dominated actions; both the Python and Node.js servers prune
  sub-threshold tail actions and renormalize surviving legal choices in lockstep.
- **Native C++ traversal with batched GPU inference.** Pure Python tree stepping
  and feature encoding left the GPU idle; compiling the identical state machine
  and encoder into a C++17/OpenMP shared library drives large BF16 GPU waves at
  >1M nodes/sec while keeping the Python implementation as a differential test
  reference. The Python, C++, and production JavaScript (`src/backend/deepcfr/`)
  encoders share the same feature layout contract, verified by cross-runtime
  parity tests so exported `.dcp` models serve identically in Node.js without
  Python or PyTorch.
- **Measurement discipline.** Every training run is evaluated with duplicate
  deals against scripted recreational archetypes, a multiway LBR probe,
  Acevedo's 6-max preflop charts, GPU-batched checkpoint-vs-checkpoint matches
  (`deepcfr vs-ckpt`), and direct head-to-head matches against `noregrets` over
  the shared Pluton JSON-lines protocol.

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
- **C++17/OpenMP (`fast_trav.cpp`) + RTX 3060 Ti BF16:** **`1.18M–1.68M nodes/sec`** (**~125–170x faster**, verified against Python on 5,000 7-card hands & 250 full variable-stack hands).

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

### 4. Next Scaling Steps

1. **Real-time turn/river subgame refinement:** Adding a lightweight value head or depth-limited search in Node.js for late-street spots.
2. **Longer training runs:** Scaling to `600–800` iterations with `512x6` (`14.9 MB`, `~3 ms/decision` in Node.js) for tighter multiway postflop convergence.
