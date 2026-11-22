"""Tests for Deep CFR (arXiv:1811.00164) convergence on Leduc Hold'em."""

import torch

from deepcfr.gpu_cfr import compile_leduc, compute_exploitability
from deepcfr.trainer_leduc import LeducDeepCFRConfig, train_deep_cfr_leduc


def test_deep_cfr_leduc_reduces_exploitability() -> None:
    device = "cuda" if torch.cuda.is_available() else "cpu"
    game = compile_leduc(device)
    uniform_exp = compute_exploitability(game, game.uniform_strategy_ia).exploitability

    cfg = LeducDeepCFRConfig(
        iterations=40,
        traversals_per_iter=800,
        adv_train_steps=500,
        strat_train_steps=1200,
        batch_size=512,
        hidden_dim=128,
        lr=1e-3,
        seed=7,
        device=device,
        use_cuda_graph=(device == "cuda"),
    )
    res = train_deep_cfr_leduc(cfg, compiled=game, eval_every=40)
    assert res.final_exploitability < 0.35, (
        f"Deep CFR failed to converge: exp={res.final_exploitability:.4f} (uniform={uniform_exp:.4f})"
    )
    assert res.final_exploitability < uniform_exp * 0.15
