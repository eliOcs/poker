"""Tests for multi-round GPU ReBeL self-play training and rebel-train CLI."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    PREFLOP_CLASSES,
    CompactTurnCFVNet,
    PreflopCFVNet,
    ReBeLConfig,
    collect_on_policy_pbs,
    export_flop_cfv_bin,
    export_preflop_cfv_bin,
    export_turn_cfv_bin,
    load_flop_cfv_bin,
    merge_npz_datasets,
    run_rebel_self_play,
)
from deepcfr.pbs.rebel import _retrain_postflop


@pytest.mark.parametrize("emb_dim", [0, 16])
def test_rebel_self_play_round_and_cli(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], emb_dim: int
) -> None:
    a, b, m = tmp_path / "a.npz", tmp_path / "b.npz", tmp_path / "m.npz"
    np.savez(a, x=np.ones((2, 3), dtype=np.float32))
    np.savez(b, x=np.zeros((3, 3), dtype=np.float32))
    assert merge_npz_datasets(None, b, b) == b
    merge_npz_datasets(None, b, m)
    assert np.load(m)["x"].shape == (3, 3)
    merge_npz_datasets(a, b, m)
    assert np.load(m)["x"].shape == (5, 3)

    torch.manual_seed(1)
    t_net = CompactTurnCFVNet(hidden_dim=16).eval()
    f_net = CompactTurnCFVNet(hidden_dim=16).eval()
    p_net = PreflopCFVNet(hidden_dim=16).eval()
    t_bin = export_turn_cfv_bin(t_net, tmp_path / "t0.bin")
    f_bin = export_flop_cfv_bin(f_net, tmp_path / "f0.bin")
    p_bin = export_preflop_cfv_bin(p_net, tmp_path / "p0.bin")
    out_dir = tmp_path / "rebel"

    # Insufficient/empty postflop batches gracefully skip retraining.
    batch = collect_on_policy_pbs(t_net, f_net, p_net, num_episodes=6, explore_eps=0.5, iters=4)
    cfg_s, cpu = ReBeLConfig(oracle_iters=4, train_epochs=1), torch.device("cpu")
    assert _retrain_postflop("turn", [], None, t_bin, tmp_path, cfg_s, 0, cpu)[:3] == (
        None,
        t_bin,
        0.0,
    )
    ds1, net1, mae1, _ = _retrain_postflop(
        "turn", batch.turn_pbs[:2], None, t_bin, tmp_path, cfg_s, 0, cpu
    )
    assert ds1 is not None and net1 == t_bin and mae1 == 0.0

    cmd = (
        f"rebel-train --out-dir {out_dir} --turn-net {t_bin} --flop-net {f_bin} "
        f"--preflop-net {p_bin} --rounds 2 --episodes 12 --pf-flops 2 --iters 4 "
        f"--epochs 2 --compact-hidden 16 --preflop-hidden 16 --emb-dim {emb_dim} --seed 5 --device cpu"
    )
    cli_main(cmd.split())
    stdout = capsys.readouterr().out
    assert "[ReBeL round 1]" in stdout and "[ReBeL round 2]" in stdout
    for rel in (
        "turn_net/turn-cfv-net.bin",
        "flop_net/flop-cfv-net.bin",
        "preflop_net/preflop-cfv-net.bin",
    ):
        assert (out_dir / "round_2" / rel).exists()
    assert load_flop_cfv_bin(out_dir / "round_2/flop_net/flop-cfv-net.bin").emb_dim == emb_dim
    merged = np.load(out_dir / "round_2" / "preflop_merged.npz")
    assert merged["v0"].shape == (24, PREFLOP_CLASSES)
    zs = (merged["w0"] * merged["v0"]).sum(axis=1) + (merged["w1"] * merged["v1"]).sum(axis=1)
    assert float(np.abs(zs).max()) < 1e-5
    turn_merged = np.load(out_dir / "round_2" / "turn_merged.npz")
    assert float(np.abs(turn_merged["v0"]).max()) > 0.05 and float(turn_merged["spr"].min()) == 0.0
    with pytest.raises(ValueError, match="Need rounds"):
        run_rebel_self_play(out_dir, (t_bin, f_bin, p_bin), ReBeLConfig(rounds=0))
