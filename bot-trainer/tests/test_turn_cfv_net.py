"""Behavioral tests for Turn-End PBS CFV networks, binary export, and training."""

from __future__ import annotations

import json
import struct
from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.games.cards import parse_card
from deepcfr.pbs import (
    TURN_CLUSTERS,
    TURN_COMBOS,
    TURN_CTX_DIM,
    CompactTurnCFVNet,
    encode_spr_features,
    export_flop_cfv_bin,
    export_turn_cfv_bin,
    extract_flop_combo_features,
    extract_turn_combo_features,
    flop_valid_opp_mass,
    generate_flop_pbs_dataset,
    generate_turn_pbs_dataset,
    load_flop_cfv_bin,
    load_turn_cfv_bin,
    train_flop_cfv_model,
    train_turn_cfv_model,
    turn_valid_opp_mass,
)
from deepcfr.pbs.turn_cfv_net import blocked_mass
from deepcfr.pbs.turn_features import COMBO_STATIC_FEAT_DIM, street_pair_tables
from deepcfr.pbs.turn_solver import eval_leaf_cfvs

_NODE_TESTS = Path(__file__).resolve().parents[2] / "test" / "backend" / "deepcfr"


def test_turn_cfv_nets_zero_sum_and_bin_roundtrip(tmp_path: Path) -> None:
    torch.manual_seed(7)
    ctx = torch.randn(4, TURN_CTX_DIM)
    m0 = torch.softmax(torch.randn(4, TURN_CLUSTERS), dim=1)
    m1 = torch.softmax(torch.randn(4, TURN_CLUSTERS), dim=1)

    compact = CompactTurnCFVNet(hidden_dim=16).eval()
    v0, v1 = compact(ctx, m0, m1)
    assert torch.allclose((m0 * v0).sum(dim=1) + (m1 * v1).sum(dim=1), torch.zeros(4), atol=1e-5)

    bin_path = export_turn_cfv_bin(compact, tmp_path / "turn-cfv-net.bin")
    reloaded = load_turn_cfv_bin(bin_path).eval()
    rv0, rv1 = reloaded(ctx, m0, m1)
    assert torch.allclose(v0, rv0, atol=1e-7) and torch.allclose(v1, rv1, atol=1e-7)

    bad_hdr = tmp_path / "bad_hdr.bin"
    bad_hdr.write_bytes(b"NOPE")
    bad_len = tmp_path / "bad_len.bin"
    bad_len.write_bytes(bin_path.read_bytes()[:-4])
    for msg, fn in (
        ("hidden_dim", lambda: CompactTurnCFVNet(hidden_dim=4)),
        ("header", lambda: load_turn_cfv_bin(bad_hdr)),
        ("Expected", lambda: load_turn_cfv_bin(bad_len)),
    ):
        with pytest.raises(ValueError, match=msg):
            fn()


def test_blocker_head_matches_brute_force_per_strength_tier() -> None:
    torch.manual_seed(3)
    net = CompactTurnCFVNet(hidden_dim=8, emb_dim=4).eval()
    _, ti, tj = street_pair_tables(48, torch.device("cpu"))
    r = torch.softmax(torch.randn(1, TURN_COMBOS), dim=1)
    cl = torch.randint(0, TURN_CLUSTERS, (1, TURN_COMBOS))
    no_emb, no_w = torch.zeros(1, TURN_COMBOS, 4), torch.zeros(1, TURN_COMBOS)
    inputs = (torch.zeros(1, TURN_CTX_DIM), *torch.zeros(2, 1, TURN_CLUSTERS), cl, no_emb, r, r)
    # Column order is the Node.js inference contract: whole range, then strongest tier first.
    lo_hi = ((0, 64), (48, 64), (32, 48), (16, 32), (0, 16))
    for k, (lo, hi) in enumerate(lo_hi):
        with torch.no_grad():
            for p in net.parameters():
                p.zero_()
            net.head_w.bias[4 + k] = 1.0
            share = net.eval_combos(*inputs, no_w, no_w)[0][0]
        for h in (0, 500, TURN_COMBOS - 1):
            blocks = (ti == ti[h]) | (tj == ti[h]) | (ti == tj[h]) | (tj == tj[h])
            exp = float(r[0, blocks & (cl[0] >= lo) & (cl[0] < hi)].sum())
            assert float(share[h]) == pytest.approx(exp, abs=1e-6)


def test_per_combo_net_roundtrip_zero_sum_and_same_cluster_split(tmp_path: Path) -> None:
    torch.manual_seed(5)
    net = CompactTurnCFVNet(hidden_dim=16, emb_dim=8, enc_hidden=12)
    ctx, cf = torch.randn(2, TURN_CTX_DIM), torch.randn(2, TURN_COMBOS, COMBO_STATIC_FEAT_DIM)
    cl = torch.zeros((2, TURN_COMBOS), dtype=torch.long)
    r = torch.zeros(2, TURN_COMBOS)
    r[:, -1] = 1.0  # the opponent holds one combo, which only the combos sharing a card block
    cf[:, -2] = cf[:, 0]  # combos 0 and -2 differ only in blockers, 0 and 2 only in features
    w0, w1 = torch.softmax(torch.randn(2, 2, TURN_COMBOS), dim=2)
    m = torch.eye(TURN_CLUSTERS)[:1].expand(2, -1)

    @torch.no_grad()
    def evaluate(n: CompactTurnCFVNet) -> torch.Tensor:
        emb = n.encode_board_combos(cf, ctx[:, :8])
        return torch.stack(n.eval_combos(ctx, m, m, cl, emb, r, r, w0, w1))

    v = evaluate(net)
    assert float(((w0 * v[0]).sum(dim=1) + (w1 * v[1]).sum(dim=1)).abs().max()) < 1e-5
    assert float((v[:, :, [2, -2]] - v[:, :, :1]).abs().min()) > 1e-4

    with pytest.raises(ValueError, match="combo embeddings"):
        net(ctx, m, m)

    for export, load, magic in (
        (export_turn_cfv_bin, load_turn_cfv_bin, b"TCFV02"),
        (export_flop_cfv_bin, load_flop_cfv_bin, b"FCFV02"),
    ):
        path = export(net, tmp_path / "v2.bin")
        raw = path.read_bytes()
        assert raw[:20] == magic + bytes(2) + struct.pack("<III", 16, 8, 12)
        assert raw[-32:] == net.c_enc2.bias.detach().numpy().astype("<f4").tobytes()
        assert torch.equal(evaluate(load(path)), v)
        no_emb = raw[:12] + bytes(4) + raw[16:]
        for bad, msg in ((raw[:16], "header"), (no_emb, "header"), (raw[:-4], "Expected")):
            path.write_bytes(bad)
            with pytest.raises(ValueError, match=msg):
                load(path)


def test_per_combo_values_match_the_fixture_shared_with_node(tmp_path: Path) -> None:
    parity = json.loads((_NODE_TESTS / "combo-cfv-parity.json").read_text())
    path = tmp_path / "net.bin"
    export_turn_cfv_bin(CompactTurnCFVNet(8, emb_dim=4, enc_hidden=6), path)
    n_floats = (path.stat().st_size - 20) // 4
    weights = ((np.arange(n_floats) * 7919 % 2003) / 2003 - 0.5) / 2
    spr = torch.from_numpy(encode_spr_features(np.array([2.0])))
    for street, magic, load, extract, live, cards in (
        ("turn", b"TCFV02", load_turn_cfv_bin, extract_turn_combo_features, 48, "Ah 8h 3h 2c"),
        ("flop", b"FCFV02", load_flop_cfv_bin, extract_flop_combo_features, 49, "7h 7d 5h"),
    ):
        dims = struct.pack("<III", 8, 4, 6)
        path.write_bytes(magic + bytes(2) + dims + weights.astype("<f4").tobytes())
        net, board = load(path), np.array([parse_card(c) for c in cards.split()])
        bf, cl, cf = (torch.from_numpy(x)[None] for x in extract(board))
        i = torch.arange(cl.shape[1])[None]
        r0, r1, none = i * 37 % 101 / 101, i * 53 % 97 / 97, torch.zeros(i.shape)
        emb, ctx = net.encode_board_combos(cf, bf), torch.cat([bf, spr], dim=1)
        got = []
        for a, b, p in ((r0, r1, 0), (r0, r1, 1), (none, r1, 0), (r0, none, 1)):
            # Node pays half the pot plus the zero-sum value of a leaf pot of 2.
            opp, pairs = (b, a)[p], street_pair_tables(live, torch.device("cpu"))
            fold = 0.5 * (opp.sum() - blocked_mass(opp, *pairs))
            cfv = eval_leaf_cfvs(net, ctx, a, b, cl, emb, live)[p]
            got.append((fold + 2 * cfv)[0, parity["combos"]].tolist())
        assert np.allclose(got, parity[street], atol=1e-3)


def test_train_turn_cfv_cli_convergence_and_artifacts(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ds_path = generate_turn_pbs_dataset(
        tmp_path / "ds.npz", num_samples=8, iters=8, seed=19, device=torch.device("cpu")
    )
    out_dir = tmp_path / "cfv_out"
    cmd = (
        f"train-turn-cfv --dataset {ds_path} --out-dir {out_dir} --epochs 25 "
        f"--batch-size 4 --compact-hidden 24 --seed 19 --device cpu"
    ).split()
    cli_main(cmd)
    out = capsys.readouterr().out
    assert "Trained Turn CFV net" in out and "val_mae=" in out

    # Verify the exported .bin reloads cleanly and beats an all-zero predictor on the dataset.
    data = np.load(ds_path)
    ctx = torch.from_numpy(
        np.concatenate([data["board_feats"], encode_spr_features(data["spr"])], axis=1)
    ).to(dtype=torch.float32)
    m0, m1 = torch.from_numpy(data["m0"]), torch.from_numpy(data["m1"])
    v0, v1 = torch.from_numpy(data["v0"]), torch.from_numpy(data["v1"])
    r0, r1 = torch.from_numpy(data["r0"]), torch.from_numpy(data["r1"])
    cl_t = torch.from_numpy(data["clusters"].astype(np.int64))
    vo1, vo0 = turn_valid_opp_mass(r1), turn_valid_opp_mass(r0)
    cw0 = torch.zeros_like(m0).scatter_add_(1, cl_t, r0 * vo1)
    cw1 = torch.zeros_like(m1).scatter_add_(1, cl_t, r1 * vo0)

    compact = load_turn_cfv_bin(out_dir / "turn-cfv-net.bin").eval()
    with torch.no_grad():
        p0, p1 = compact(ctx, m0, m1, cw0, cw1)
    c_cfv0, c_cfv1 = p0.gather(1, cl_t) * vo1, p1.gather(1, cl_t) * vo0
    assert torch.allclose(
        (r0 * c_cfv0).sum(1) + (r1 * c_cfv1).sum(1), torch.zeros(len(r0)), atol=1e-5
    )
    pred_mae = float(0.5 * ((m0 * (p0 - v0).abs()).sum(1) + (m1 * (p1 - v1).abs()).sum(1)).mean())
    zero_mae = float(0.5 * ((m0 * v0.abs()).sum(1) + (m1 * v1.abs()).sum(1)).mean())
    assert pred_mae < 0.6 * zero_mae

    tiny_ds = generate_turn_pbs_dataset(
        tmp_path / "tiny.npz", num_samples=2, iters=4, seed=1, device=torch.device("cpu")
    )
    base_d = {k: data[k].copy() for k in data.files}

    def _save_bad(name: str, mutate: dict[str, np.ndarray] | None = None, drop: str = "") -> Path:
        d = {k: v.copy() for k, v in base_d.items() if k != drop}
        if mutate:
            d.update(mutate)
        p = tmp_path / f"{name}.npz"
        np.savez(p, **d)  # type: ignore[arg-type]
        return p

    for msg, fn in (
        ("Invalid epochs", lambda: train_turn_cfv_model(ds_path, out_dir, epochs=0)),
        ("Invalid epochs", lambda: train_turn_cfv_model(ds_path, out_dir, val_frac=0.6)),
        ("at least 4", lambda: train_turn_cfv_model(tiny_ds, out_dir, epochs=1)),
        ("missing", lambda: train_turn_cfv_model(_save_bad("miss", drop="v1"), out_dir, epochs=1)),
        (
            "shape",
            lambda: train_turn_cfv_model(
                _save_bad("shape", {"v0": np.zeros((8, 3), dtype=np.float32)}), out_dir, epochs=1
            ),
        ),
        (
            "non-finite",
            lambda: train_turn_cfv_model(
                _save_bad("nan", {"cfv0": np.full_like(base_d["cfv0"], np.nan)}), out_dir, epochs=1
            ),
        ),
        (
            "spr values must be non-negative",
            lambda: train_turn_cfv_model(
                _save_bad("spr", {"spr": -base_d["spr"]}), out_dir, epochs=1
            ),
        ),
        (
            "out of bounds",
            lambda: train_turn_cfv_model(
                _save_bad("cl", {"clusters": np.full_like(base_d["clusters"], 99)}),
                out_dir,
                epochs=1,
            ),
        ),
        (
            "probability",
            lambda: train_turn_cfv_model(
                _save_bad("neg", {"r0": -np.ones_like(base_d["r0"])}), out_dir, epochs=1
            ),
        ),
    ):
        with pytest.raises(ValueError, match=msg):
            fn()


@pytest.mark.parametrize("street", ["turn", "flop"])
def test_per_combo_training_learns_the_values_of_rarely_held_hands(
    tmp_path: Path, street: str
) -> None:
    turn = street == "turn"
    ds = tmp_path / "ds.npz"
    if turn:
        generate_turn_pbs_dataset(ds, num_samples=8, iters=1, seed=5)
    else:
        turn_net = export_turn_cfv_bin(CompactTurnCFVNet(hidden_dim=8), tmp_path / "turn.bin")
        generate_flop_pbs_dataset(ds, turn_net, num_samples=8, iters=1, seed=5)
    valid_opp_mass = turn_valid_opp_mass if turn else flop_valid_opp_mass
    combo_features = extract_turn_combo_features if turn else extract_flop_combo_features

    # Both players almost never hold a weak hand, and weak hands lose half the pot.
    data = dict(np.load(ds))
    rare = data["clusters"] < TURN_CLUSTERS // 2
    reach = np.where(rare, 1e-6, 1.0).astype(np.float32)
    reach /= reach.sum(axis=1, keepdims=True)
    r = torch.from_numpy(reach)
    cfv = torch.where(torch.from_numpy(rare), -0.5 * valid_opp_mass(r), 0.0).numpy()
    np.savez(ds, **{**data, "r0": reach, "r1": reach, "cfv0": cfv, "cfv1": cfv})

    train = train_turn_cfv_model if turn else train_flop_cfv_model
    res = train(
        ds, tmp_path / "out", epochs=30, batch_size=4, lr=5e-3, compact_hidden=16, emb_dim=4
    )
    net = (load_turn_cfv_bin if turn else load_flop_cfv_bin)(res.bin_path)
    board_feats = torch.from_numpy(data["board_feats"]).float()
    ctx = torch.cat([board_feats, torch.from_numpy(encode_spr_features(data["spr"]))], dim=1)
    feats = torch.from_numpy(np.stack([combo_features(b)[2] for b in data["boards"]]))
    clusters = torch.from_numpy(data["clusters"].astype(np.int64))
    with torch.no_grad():
        emb = net.encode_board_combos(feats, board_feats)
        cfv0, _ = eval_leaf_cfvs(net, ctx, r, r, clusters, emb, 48 if turn else 49)
    ev = (cfv0 / valid_opp_mass(r)).numpy()
    assert ev[rare].mean() == pytest.approx(-0.5, abs=0.05)
