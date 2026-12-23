"""Export a trained RNaD ActionSequenceTransformer checkpoint to compact .rnad binary format."""

from __future__ import annotations

import json
import struct
from pathlib import Path

from deepcfr.games.abstraction import NUM_ACTIONS

from .nlhe_trainer import policy_net_from_checkpoint, read_rnad_checkpoint
from .transformer import ACTION_TOKEN_DIM, MAX_ACTION_SEQ, STATE_FEAT_DIM

RNAD_MAGIC = b"RNAD0001"
RNAD_FORMAT_VERSION = 1


def expected_rnad_tensor_specs(
    *,
    d_model: int,
    nhead: int,
    num_layers: int,
    card_embed_dim: int = 32,
    num_actions: int = NUM_ACTIONS,
    state_feat_dim: int = STATE_FEAT_DIM,
    action_token_dim: int = ACTION_TOKEN_DIM,
    max_action_seq: int = MAX_ACTION_SEQ,
) -> list[tuple[str, list[int]]]:
    """List every ActionSequenceTransformer tensor's name and shape in file order."""
    del nhead  # PyTorch packs all heads into d_model-wide tensors, so no shape depends on it.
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
        ("state_proj.weight", [d_model, state_feat_dim + card_out]),
        ("state_proj.bias", [d_model]),
        ("action_proj.weight", [d_model, action_token_dim]),
        ("action_proj.bias", [d_model]),
        ("pos_emb", [1, max_action_seq + 1, d_model]),
    ]
    for i in range(num_layers):
        layer = f"encoder.layers.{i}"
        specs.extend(
            [
                (f"{layer}.norm1.weight", [d_model]),
                (f"{layer}.norm1.bias", [d_model]),
                (f"{layer}.self_attn.in_proj_weight", [d_model * 3, d_model]),
                (f"{layer}.self_attn.in_proj_bias", [d_model * 3]),
                (f"{layer}.self_attn.out_proj.weight", [d_model, d_model]),
                (f"{layer}.self_attn.out_proj.bias", [d_model]),
                (f"{layer}.norm2.weight", [d_model]),
                (f"{layer}.norm2.bias", [d_model]),
                (f"{layer}.linear1.weight", [d_model * 2, d_model]),
                (f"{layer}.linear1.bias", [d_model * 2]),
                (f"{layer}.linear2.weight", [d_model, d_model * 2]),
                (f"{layer}.linear2.bias", [d_model]),
            ]
        )
    specs.extend(
        [
            ("out_norm.weight", [d_model]),
            ("out_norm.bias", [d_model]),
            ("policy_head.weight", [num_actions, d_model]),
            ("policy_head.bias", [num_actions]),
            ("value_head.weight", [1, d_model]),
            ("value_head.bias", [1]),
        ]
    )
    return specs


def export_rnad_binary(checkpoint_path: str | Path, output_path: str | Path) -> Path:
    """Write the policy a checkpoint plays; raises ValueError if the checkpoint is invalid."""
    payload, cfg = read_rnad_checkpoint(checkpoint_path)
    round_idx = payload.get("round_idx", cfg.rounds)
    if type(round_idx) is not int or round_idx < 0:
        raise ValueError(f"RNaD checkpoint round_idx must be non-negative, got {round_idx!r}")
    net = policy_net_from_checkpoint(payload, cfg)
    embed_dim = net.card_branch.rank_emb.embedding_dim
    specs = expected_rnad_tensor_specs(
        d_model=cfg.d_model, nhead=cfg.nhead, num_layers=cfg.num_layers, card_embed_dim=embed_dim
    )
    weights = net.state_dict()
    chunks = [weights[name].numpy().astype("<f4", copy=False).tobytes() for name, _ in specs]
    header = {
        "formatVersion": RNAD_FORMAT_VERSION,
        "dtype": "float32",
        "roundIdx": round_idx,
        "dModel": int(cfg.d_model),
        "nhead": int(cfg.nhead),
        "numLayers": int(cfg.num_layers),
        "cardEmbedDim": int(embed_dim),
        "numActions": NUM_ACTIONS,
        "stateFeatDim": STATE_FEAT_DIM,
        "actionTokenDim": ACTION_TOKEN_DIM,
        "maxActionSeq": MAX_ACTION_SEQ,
        "tensors": [{"name": name, "shape": shape} for name, shape in specs],
    }
    header_bytes = json.dumps(header, separators=(",", ":")).encode("utf-8")
    pad_len = -(len(RNAD_MAGIC) + 4 + len(header_bytes)) % 4
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    framing = RNAD_MAGIC + struct.pack("<I", len(header_bytes)) + header_bytes + b"\x00" * pad_len
    out.write_bytes(b"".join([framing, *chunks]))
    return out
