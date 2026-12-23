"""Tests for exporting RNaD checkpoints to the compact .rnad binary format."""

import json
import math
import re
import struct
from pathlib import Path

import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.policy import DeepCFRPolicy
from deepcfr.rnad import (
    ActionSequenceTransformer,
    NLHERNaDConfig,
    RNaDDistillConfig,
    distill_blueprint_to_rnad,
    expected_rnad_tensor_specs,
    export_rnad_binary,
    train_rnad_nlhe,
)


def _save_random_checkpoint(path: Path, **saved: object) -> ActionSequenceTransformer:
    net = ActionSequenceTransformer(d_model=64, nhead=4, num_layers=2)
    with torch.no_grad():
        for param in net.parameters():
            param.normal_()
    cfg = NLHERNaDConfig(d_model=64, nhead=4, num_layers=2)
    torch.save({"config": cfg, "state_dict": net.state_dict(), **saved}, path)
    return net


def _read_rnad(path: Path) -> tuple[dict[str, object], dict[str, bytes]]:
    raw = path.read_bytes()
    header_end = 12 + struct.unpack_from("<I", raw, 8)[0]
    header = json.loads(raw[12:header_end])
    offset = math.ceil(header_end / 4) * 4
    assert (raw[:8], raw[header_end:offset]) == (b"RNAD0001", bytes(offset - header_end))
    tensors: dict[str, bytes] = {}
    for spec in header["tensors"]:
        end = offset + 4 * math.prod(spec["shape"])
        tensors[spec["name"]], offset = raw[offset:end], end
    assert offset == len(raw)
    return header, tensors


def _weight_bytes(net: ActionSequenceTransformer) -> dict[str, bytes]:
    return {name: t.numpy().astype("<f4").tobytes() for name, t in net.state_dict().items()}


def test_specs_list_every_transformer_tensor_in_forward_order() -> None:
    net = ActionSequenceTransformer(d_model=48, nhead=2, num_layers=1, card_embed_dim=8)
    specs = expected_rnad_tensor_specs(d_model=48, nhead=2, num_layers=1, card_embed_dim=8)
    assert dict(specs) == {name: list(t.shape) for name, t in net.state_dict().items()}
    modules = [re.sub(r"\.(in_proj_)?(weight|bias)$", "", name).split(".")[-1] for name, _ in specs]
    forward_order = """rank_emb suit_emb card_emb fc1 fc2 norm state_proj action_proj pos_emb
        norm1 self_attn out_proj norm2 linear1 linear2 out_norm policy_head value_head"""
    assert list(dict.fromkeys(modules)) == forward_order.split()


# One more digit per round shifts the header end through all four alignments.
@pytest.mark.parametrize("round_idx", [7, 70, 700, 7000])
def test_export_round_trips_every_weight_bit_for_bit(tmp_path: Path, round_idx: int) -> None:
    net = _save_random_checkpoint(tmp_path / "rnad.pt", round_idx=round_idx)
    header, tensors = _read_rnad(export_rnad_binary(tmp_path / "rnad.pt", tmp_path / "a/b.rnad"))
    specs = expected_rnad_tensor_specs(d_model=64, nhead=4, num_layers=2)
    assert header.pop("tensors") == [{"name": name, "shape": shape} for name, shape in specs]
    sizes = {"dModel": 64, "nhead": 4, "numLayers": 2, "cardEmbedDim": 32, "numActions": 8}
    sizes |= {"stateFeatDim": 102, "actionTokenDim": 16, "maxActionSeq": 32}
    assert header == {"formatVersion": 1, "dtype": "float32", "roundIdx": round_idx, **sizes}
    assert tensors == _weight_bytes(net)


def test_export_prefers_the_ema_policy(tmp_path: Path) -> None:
    out_dir, path = str(tmp_path), tmp_path / "rnad_nlhe.pt"
    cfg = NLHERNaDConfig(rounds=1, hands_per_round=4, d_model=32, anchor_ema=0.1, out_dir=out_dir)
    ema_net = train_rnad_nlhe(cfg).net
    _, tensors = _read_rnad(export_rnad_binary(path, tmp_path / "net.rnad"))
    assert tensors == _weight_bytes(ema_net)
    raw_bias = torch.load(path, weights_only=False)["state_dict"]["policy_head.bias"]
    assert tensors["policy_head.bias"] != raw_bias.numpy().tobytes()


def test_cli_exports_a_distilled_checkpoint(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    net = NLHEDeepCFRNet(NLHE_FEATURE_DIM, NUM_ACTIONS, 16, card_embed_dim=4, num_blocks=1)
    cfg = RNaDDistillConfig(rounds=1, hands_per_round=4, d_model=32, out_dir=str(tmp_path))
    student = distill_blueprint_to_rnad(DeepCFRPolicy(net), cfg).net
    path, out = tmp_path / "rnad_nlhe.pt", tmp_path / "net.rnad"
    cli_main(["rnad-export", "--checkpoint", str(path), "--out", str(out)])
    size_mb = out.stat().st_size / 1024**2
    assert capsys.readouterr().out == f"[RNaD Export] {path} -> {out} ({size_mb:.2f} MB)\n"
    header, tensors = _read_rnad(out)
    assert header["roundIdx"] == 0
    assert tensors == _weight_bytes(student)


def test_export_without_a_saved_round_uses_the_configured_rounds(tmp_path: Path) -> None:
    _save_random_checkpoint(tmp_path / "rnad.pt")
    header, _ = _read_rnad(export_rnad_binary(tmp_path / "rnad.pt", tmp_path / "net.rnad"))
    assert header["roundIdx"] == NLHERNaDConfig().rounds


@pytest.mark.parametrize("round_idx", [-1, True, 1.0])
def test_export_rejects_a_corrupt_round(tmp_path: Path, round_idx: object) -> None:
    _save_random_checkpoint(tmp_path / "rnad.pt", round_idx=round_idx)
    with pytest.raises(ValueError, match="round_idx must be non-negative, got"):
        export_rnad_binary(tmp_path / "rnad.pt", tmp_path / "net.rnad")
