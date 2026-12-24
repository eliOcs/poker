"""Tests for card-compatible Bayes-conditioned ReBeL on-policy rollouts."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    FLOP_COMBOS,
    PREFLOP_CLASSES,
    PREFLOP_COMBOS,
    TURN_COMBOS,
    CompactTurnCFVNet,
    PreflopCFVNet,
    build_preflop_tree,
    build_river_tree,
    collect_on_policy_pbs,
    export_flop_cfv_bin,
    export_preflop_cfv_bin,
    export_turn_cfv_bin,
    flop_valid_opp_mass,
    turn_valid_opp_mass,
)
from deepcfr.pbs.rebel_rollout import (
    _PF_I,
    _PF_J,
    _legal_leaf_mask,
    _rem_spr,
    _sample_conditioned_cards,
    _sample_leaves,
    _step_street,
)


def test_card_compatible_rollout_and_cli(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    torch.manual_seed(0)
    t_net = CompactTurnCFVNet(hidden_dim=16).eval()
    f_net = CompactTurnCFVNet(hidden_dim=16).eval()
    p_net = PreflopCFVNet(hidden_dim=16).eval()
    batch = collect_on_policy_pbs(t_net, f_net, p_net, num_episodes=12, explore_eps=0.7, iters=4)
    assert len(batch.preflop_pbs) == 12 and len(batch.flop_pbs) >= 1 and len(batch.turn_pbs) >= 1
    for spr, r0, r1 in batch.preflop_pbs:
        assert spr >= 0.0 and float(r0.sum()) == pytest.approx(1.0, abs=1e-4)
        assert float(r1.sum()) == pytest.approx(1.0, abs=1e-4)
    flop_boards = {tuple(b3.tolist()): spr for b3, spr, _, _ in batch.flop_pbs}
    for b3, spr, r0, r1 in batch.flop_pbs:
        assert (
            b3.shape == (3,)
            and len(set(b3.tolist())) == 3
            and 0 <= int(b3.min()) <= int(b3.max()) < 52
        )
        assert spr >= 0.0 and r0.shape == (FLOP_COMBOS,) and r1.shape == (FLOP_COMBOS,)
        assert float(r0.sum()) == pytest.approx(1.0, abs=1e-4) and float(r1.sum()) == pytest.approx(
            1.0, abs=1e-4
        )
        assert float((torch.from_numpy(r0) * flop_valid_opp_mass(torch.from_numpy(r1))).sum()) > 0.0
    assert min(spr for _, spr, _, _ in batch.turn_pbs) == 0.0
    for b4, spr, r0, r1 in batch.turn_pbs:
        assert (
            b4.shape == (4,)
            and len(set(b4.tolist())) == 4
            and 0 <= int(b4.min()) <= int(b4.max()) < 52
        )
        assert (
            tuple(b4[:3].tolist()) in flop_boards
            and spr <= flop_boards[tuple(b4[:3].tolist())] + 1e-3
        )
        assert spr >= 0.0 and r0.shape == (TURN_COMBOS,) and r1.shape == (TURN_COMBOS,)
        assert float(r0.sum()) == pytest.approx(1.0, abs=1e-4) and float(r1.sum()) == pytest.approx(
            1.0, abs=1e-4
        )
        assert float((torch.from_numpy(r0) * turn_valid_opp_mass(torch.from_numpy(r1))).sum()) > 0.0

    # Short stack (2.0 BB) masks 2.5+ opens & 3x raises as illegal; exploration never picks them.
    tree, _ = build_preflop_tree(torch.tensor([2.0, 200.0]))
    mask = _legal_leaf_mask(tree)
    assert int(mask[0].sum()) < int(mask[1].sum())
    zeros, rng = [torch.zeros((2, PREFLOP_CLASSES)) for _ in tree.nodes], np.random.default_rng(0)
    for _ in range(25):
        picked = _sample_leaves(tree, zeros, zeros, 0, 1.0, rng)
        assert bool(mask[0, picked[0]]) and bool(mask[1, picked[1]])

    # Exact card-compatible joint reach: colliding single-combo leaf gets 0 weight vs disjoint leaf.
    ftree = build_river_tree(torch.tensor([5.0]), bet_fractions=(0.5,), max_raises=1)
    r0_f = [torch.zeros((1, FLOP_COMBOS)) for _ in ftree.nodes]
    r1_f = [torch.zeros((1, FLOP_COMBOS)) for _ in ftree.nodes]
    r0_f[ftree.showdown_ids[0]][0, 0] = 1.0
    r1_f[ftree.showdown_ids[0]][0, 0] = 1.0
    r0_f[ftree.showdown_ids[1]][0, 0] = 1.0
    r1_f[ftree.showdown_ids[1]][0, -1] = 1.0
    for _ in range(10):
        assert int(_sample_leaves(ftree, r0_f, r1_f, 1, 0.0, rng)[0]) == 1

    # Conditioned board sampling excludes cards held in single-combo ranges (plus zero-mass fallback).
    s0, s1 = np.zeros(PREFLOP_COMBOS, dtype=np.float32), np.zeros(PREFLOP_COMBOS, dtype=np.float32)
    s0[0], s1[-1] = 1.0, 1.0
    for _ in range(10):
        b3 = _sample_conditioned_cards(s0, s1, _PF_I, _PF_J, 52, 3, rng)
        assert len({0, 1, 50, 51}.intersection(b3.tolist())) == 0
    assert len(_sample_conditioned_cards(s0, s0, _PF_I, _PF_J, 52, 3, rng)) == 3
    assert _rem_spr(2.1, float(np.float32(2.6))) == 0.0 and _rem_spr(2.1, 1.0) > 0.5
    assert _step_street([], f_net, True, 4, 0.25, rng, torch.device("cpu")) == []
    t_bin = export_turn_cfv_bin(t_net, tmp_path / "t.bin")
    f_bin = export_flop_cfv_bin(f_net, tmp_path / "f.bin")
    p_bin = export_preflop_cfv_bin(p_net, tmp_path / "p.bin")
    cli_main(
        f"rebel-collect --turn-net {t_bin} --flop-net {f_bin} --preflop-net {p_bin} --episodes 4 --iters 4 --device cpu".split()
    )
    assert "[ReBeL rollout]" in capsys.readouterr().out
    with pytest.raises(ValueError, match="Invalid num_episodes"):
        collect_on_policy_pbs(t_net, f_net, p_net, num_episodes=0)
