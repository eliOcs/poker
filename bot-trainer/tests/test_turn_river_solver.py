"""Tests for the joint HU turn+river solver against a hand-solvable game."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.games.cards import parse_card
from deepcfr.pbs import (
    TURN_COMBOS,
    CompactTurnCFVNet,
    export_turn_cfv_bin,
    generate_flop_pbs_dataset,
    solve_turn_river,
    turn_play_exploitability,
)

_BOARD = np.sort([parse_card(c) for c in ("As", "Ks", "Qs", "Js")]).astype(np.int32)
_LIVE = [c for c in range(52) if c not in _BOARD]
_HANDS = [(a, b) for i, a in enumerate(_LIVE) for b in _LIVE[i + 1 :]]
_NUTS, _AIR, _BLUFF_CATCHER = (
    _HANDS.index((min(a, b), max(a, b)))
    for a, b in ((parse_card(h[:2]), parse_card(h[2:])) for h in ("Ts2c", "3d4h", "9s8s"))
)


def _range(weights: dict[int, float]) -> torch.Tensor:
    r = torch.zeros(TURN_COMBOS)
    for hand, weight in weights.items():
        r[hand] = weight
    return r


def test_polar_range_bluffs_both_streets_at_the_theoretical_rate() -> None:
    # Two pot-sized bets take the whole stack. Each makes the caller indifferent when 2/3 of the
    # bets are good, so 4/9 of the turn bets are the nuts: 5 bluffs for every 4. Holding the nuts
    # 1/3 of the time then wins 3/4 of the pot, less a sliver for the river that ties the board.
    polar, catcher = _range({_NUTS: 1.0, _AIR: 2.0}), _range({_BLUFF_CATCHER: 1.0})
    sol = solve_turn_river(_BOARD, 4.0, polar, catcher, iters=80, bet_fractions=(1.0,))

    check, bet_pot = sol.strategies[0][0, :2]
    assert float(bet_pot[_NUTS]) > 0.95
    assert float(bet_pot[_AIR]) == pytest.approx(5 / 8, abs=0.05)
    assert float(check[_AIR]) == pytest.approx(3 / 8, abs=0.05)
    assert sol.ev_p0 == pytest.approx(0.25, abs=0.01)
    assert sol.exploitability < 0.005


def test_turn_play_scores_near_zero_at_equilibrium_and_badly_when_it_folds_to_every_bet() -> None:
    rng = np.random.default_rng(1)
    r0, r1 = (torch.from_numpy(rng.random(TURN_COMBOS)) for _ in range(2))
    spot = (_BOARD, 1.0, r0, r1)
    sol = solve_turn_river(*spot, iters=60, bet_fractions=(1.0,))
    assert turn_play_exploitability(*spot, sol.tree, sol.strategies) < 0.01

    overfolds = dict(sol.strategies)
    for node, strategy in overfolds.items():
        if sol.tree.nodes[node].children[0] in sol.tree.fold_ids:
            overfolds[node] = torch.zeros_like(strategy)
            overfolds[node][:, 0] = 1.0
    assert turn_play_exploitability(*spot, sol.tree, overfolds) > 0.2


def test_rejects_spots_it_cannot_solve() -> None:
    r = _range({_NUTS: 1.0})
    with pytest.raises(ValueError, match="4-card board"):
        solve_turn_river(_BOARD[:3], 1.0, r, r)
    for no_deal in (torch.zeros(TURN_COMBOS), r):
        with pytest.raises(ValueError, match="dealt together"):
            solve_turn_river(_BOARD, 1.0, r, no_deal)
    with pytest.raises(ValueError, match="no chips left to bet"):
        solve_turn_river(_BOARD, 1e-8, r, _range({_AIR: 1.0}))


def test_turn_river_verify_cli(capsys: pytest.CaptureFixture[str]) -> None:
    cli_main(
        ["turn-river-verify", "--batch", "1", "--iters", "2", "--seed", "3", "--device", "cpu"]
    )
    out = capsys.readouterr().out
    assert "[Turn+river] spots=1 iters=2" in out and "expl mean=" in out


def test_turn_play_verify_cli_compares_networks_on_the_same_turns(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    net = export_turn_cfv_bin(CompactTurnCFVNet(hidden_dim=8), tmp_path / "turn.bin")
    spots = generate_flop_pbs_dataset(tmp_path / "flop.npz", net, num_samples=6, iters=1, seed=4)
    # Only two spots can be played: in the others a player has no hand, or is all-in but for the
    # rounding error of the stack.
    data = dict(np.load(spots))
    data["r0"][2:4] = 0.0
    data["spr"][:4], data["spr"][4:] = 5.0, 1e-8
    np.savez(spots, **data)
    cmd = f"turn-play-verify --turn-net {net} {tmp_path}/copy.bin --flop-spots {spots}"
    (tmp_path / "copy.bin").write_bytes(net.read_bytes())
    fast = "--iters 1 --river-iters 1 --joint-iters 1 --live-iters 1 --device cpu --batch"
    cli_main(f"{cmd} {fast} 2".split())
    out = capsys.readouterr().out
    assert out.count("a perfect opponent wins") == 4
    assert "joint solve, 1 iterations: a perfect" in out
    assert "live search, 1 iterations: a perfect" in out
    assert "less than the first network by 0.00 ± 0.00% pot" in out

    with pytest.raises(ValueError, match="usable spots"):
        cli_main(f"{cmd} {fast} 50".split())
    with pytest.raises(SystemExit):
        cli_main(f"{cmd} {fast} 1".split())
    assert "at least 2 spots" in capsys.readouterr().err
