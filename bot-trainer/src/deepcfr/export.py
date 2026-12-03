"""Export a trained Deep CFR strategy network checkpoint to compact .dcp binary format."""

from __future__ import annotations

import json
import struct
from pathlib import Path

from deepcfr.trainer_nlhe import load_policy

DCP_MAGIC = b"DEEPCFR1"
DCP_FORMAT_VERSION = 1


def expected_tensor_specs(
    *,
    feature_dim: int,
    num_actions: int,
    hidden_dim: int,
    card_embed_dim: int,
    num_blocks: int,
) -> list[tuple[str, list[int]]]:
    card_out = card_embed_dim * 2
    specs: list[tuple[str, list[int]]] = [
        ("card_branch.rank_emb.weight", [14, card_embed_dim]),
        ("card_branch.suit_emb.weight", [5, card_embed_dim]),
        ("card_branch.card_emb.weight", [53, card_embed_dim]),
        ("card_branch.fc1.weight", [card_out, card_embed_dim * 4]),
        ("card_branch.fc1.bias", [card_out]),
        ("card_branch.fc2.weight", [card_out, card_out]),
        ("card_branch.fc2.bias", [card_out]),
        ("card_branch.norm.weight", [card_out]),
        ("card_branch.norm.bias", [card_out]),
        ("bet_fc1.weight", [hidden_dim, feature_dim - 7]),
        ("bet_fc1.bias", [hidden_dim]),
        ("bet_fc2.weight", [hidden_dim, hidden_dim]),
        ("bet_fc2.bias", [hidden_dim]),
        ("bet_norm.weight", [hidden_dim]),
        ("bet_norm.bias", [hidden_dim]),
        ("fuse.weight", [hidden_dim, card_out + hidden_dim]),
        ("fuse.bias", [hidden_dim]),
    ]
    for i in range(num_blocks):
        specs.extend(
            [
                (f"blocks.{i}.norm.weight", [hidden_dim]),
                (f"blocks.{i}.norm.bias", [hidden_dim]),
                (f"blocks.{i}.fc1.weight", [hidden_dim, hidden_dim]),
                (f"blocks.{i}.fc1.bias", [hidden_dim]),
                (f"blocks.{i}.fc2.weight", [hidden_dim, hidden_dim]),
                (f"blocks.{i}.fc2.bias", [hidden_dim]),
            ]
        )
    specs.extend(
        [
            ("out_norm.weight", [hidden_dim]),
            ("out_norm.bias", [hidden_dim]),
            ("head.weight", [num_actions, hidden_dim]),
            ("head.bias", [num_actions]),
        ]
    )
    return specs


def export_policy_dcp(checkpoint_path: str | Path, output_path: str | Path) -> Path:
    policy, meta = load_policy(checkpoint_path, device="cpu", mode="strategy")
    net = policy.model

    specs = expected_tensor_specs(
        feature_dim=net.feature_dim,
        num_actions=net.num_actions,
        hidden_dim=net.hidden_dim,
        card_embed_dim=net.card_embed_dim,
        num_blocks=net.num_blocks,
    )
    state_dict = net.state_dict()
    expected_keys = {name for name, _ in specs}
    actual_keys = set(state_dict.keys())
    if actual_keys != expected_keys:
        raise ValueError(
            f"State dict keys mismatch: missing={sorted(expected_keys - actual_keys)}, "
            f"extra={sorted(actual_keys - expected_keys)}"
        )

    payload_parts: list[bytes] = []
    for name, expected_shape in specs:
        tensor = state_dict[name].detach().cpu().contiguous()
        if list(tensor.shape) != expected_shape:
            raise ValueError(
                f"Tensor {name!r} has shape {list(tensor.shape)}, expected {expected_shape}"
            )
        payload_parts.append(tensor.numpy().astype("<f4", copy=False).tobytes())

    header = {
        "formatVersion": DCP_FORMAT_VERSION,
        "dtype": "float32",
        "iteration": int(meta.iteration),
        "featureDim": int(net.feature_dim),
        "numActions": int(net.num_actions),
        "hiddenDim": int(net.hidden_dim),
        "cardEmbedDim": int(net.card_embed_dim),
        "numBlocks": int(net.num_blocks),
        "tensors": [{"name": name, "shape": shape} for name, shape in specs],
    }
    header_bytes = json.dumps(header, separators=(",", ":")).encode("utf-8")
    pad_len = (4 - ((len(DCP_MAGIC) + 4 + len(header_bytes)) % 4)) % 4

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("wb") as handle:
        handle.write(DCP_MAGIC)
        handle.write(struct.pack("<I", len(header_bytes)))
        handle.write(header_bytes)
        if pad_len:
            handle.write(b"\x00" * pad_len)
        for chunk in payload_parts:
            handle.write(chunk)
    return out
