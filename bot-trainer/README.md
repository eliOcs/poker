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

Export the Strategy Network from any `.pt` checkpoint to the compact `.dcp` binary format (~6.7 MB float32) served directly by Pluton Poker's zero-dependency Node.js engine (`src/backend/deepcfr/serve.js`):

```bash
# 1. Export strategy weights (~6.7 MB)
.venv/bin/deepcfr export \
  --checkpoint runs/native_v2/latest.pt \
  --out runs/native_v2/deepcfr-v2.dcp

# 2. Test locally with the pure Node.js server
BOT_ENGINE_PATH=./src/backend/deepcfr/serve.js \
BOT_BLUEPRINT_PATH=./bot-trainer/runs/native_v2/deepcfr-v2.dcp \
npm start

# 3. Upload to production EBS volume and deploy
npm run upload:blueprint -- bot-trainer/runs/native_v2/deepcfr-v2.dcp
```

During training, you can also serve `.pt` checkpoints directly without exporting via `BOT_ENGINE_PATH="./bot-trainer/bin/deepcfr-serve"`.

## Design Decisions

- **No card bucketing, variable stacks native.** Canonical suit-isomorphic card
  embeddings plus lossless hand/board structure, stack/SPR, and continuous
  betting-history features let a single neural network generalize across
  arbitrary stack depths and exact human bet sizes without a shadow tree.
- **GPU-CFR for verification, Deep CFR for 6-max.** Compiling finite games into
  static depth-level GPU arrays with CUDA Graph Replay verifies exact Nash
  convergence on Leduc Hold'em; full 6-max NLHE uses batched external-sampling
  Deep CFR with GPU-resident reservoir buffers and CUDA-graphed cosine-LR AdamW.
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
  Acevedo's 6-max preflop charts, and direct head-to-head matches against
  `noregrets` over the shared Pluton JSON-lines protocol.

## Measured Benchmarks (RTX 3060 Ti 8 GB + Ryzen 5 7600)

### 1. Exact Verification on Leduc Hold'em

- **GPU-CFR (`arXiv:2609.11923`, 2,000 iters):**
  - Eager GPU: `537 it/s` (`3.72s`), exact exploitability `0.000075`, game value `-0.08565` (matches exact Nash).
  - CUDA Graph Replay (`steps_per_graph=50`): `1,251 it/s` (`1.60s`, **2.3x** faster incl. capture), exact exploitability `0.000088`.
- **Deep CFR (`arXiv:1811.00164`, 40 iters x 1,000 traversals):**
  - Exploitability drops from `2.3736` (uniform) to **`0.22–0.28`** (matching exact tabular External-Sampling MCCFR's `0.16` at the same sample budget).

### 2. C++17 + OpenMP Accelerator Speedup

- **Pure Python traversal:** `~9,500 nodes/sec`
- **C++17/OpenMP (`fast_trav.cpp`) + RTX 3060 Ti BF16:** **`1.18M–1.68M nodes/sec`** (**~125–170x faster**, verified against Python on 5,000 7-card hands & 250 full variable-stack hands).

### 3. 6-Max NLHE `native_v2` (19.9 min on RTX 3060 Ti) vs `noregrets` (`it-800m-r.nrc`, 800M iters)

`native_v2` trained for `100` iterations x `8,192` traversals (`819,200` traversals, `226.6M` nodes, `hidden_dim=384`, `4` blocks, `2.5M` GPU reservoir buffers, DCFR $t^{1.5}/t^2$ weights, CUDA-graphed cosine-LR AdamW):

| Metric | `noregrets` (`it-800m-r.nrc`) | `Deep CFR native_v2` (19.9 min, RTX 3060 Ti) |
| --- | --- | --- |
| Checkpoint size | 1,303 MB | **13 MB** (6.5 MB strategy net alone, ~200x smaller) |
| Variable stacks (20–200 BB) | No (100 BB mirror) | **Native** |
| vs `random` / `station` / `maniac` | — / `+611 ± 5241` / — | **`+4298 ± 2183`** / **`+1432 ± 754`** / **`+2909 ± 2579`** |
| vs `nit` / `tag_rec` / `mixed` | — / `-83 ± 1017` / `-741 ± 2653` | `-58 ± 505` / `-263 ± 428` / **`+1534 ± 982`** |
| Multiway LBR probe (lower = better) | — | **`-3145 ± 3345`** (LBR lost) |
| Acevedo MPT preflop jam freq | `2.52%` | **`1.02%`** (`0.0%` LJ/HJ/CO RFI) |
| **H2H 100 BB (`1 DCFR vs 5 NR` / `1 NR vs 5 DCFR`)** | — | **`+675 ± 924`** / **`-599 ± 865`** (3,000 dup hands) |
| **H2H Variable 20–200 BB (`1 DCFR vs 5 NR` / `1 NR vs 5 DCFR`)** | — | **`-24 ± 721`** / **`-993 ± 777`** (3,000 dup hands) |
| **Pooled H2H (6,000 dup hands)** | — | **Deep CFR leads by `+561 ± 412 mbb/hand` (`p < 0.008`)** |

### 4. Next Scaling Steps (Local & AWS)

1. **Train longer & reduce preflop limping / tighten `tag_rec` edge:** `native_v2` still limps strong hands early (a known zero-rake early-CFR basin) and ran only 100 iterations (~20 min). Running `300–500` iterations x `16,384` traversals (~1.5–3 hours locally on the RTX 3060 Ti, or ~20 min on an AWS L4/A10G/A100) with larger buffers (`4M–8M` on 24 GB VRAM) will sharpen 3-bet/4-bet and postflop play against `tag_rec` and `nit`.
2. **Distillation & serving optimization (once poker strength is locked in):** Export the final Strategy Network to ONNX / INT8 or a compact C++ / Rust inference binary for ultra-cheap Graviton production hosting.
