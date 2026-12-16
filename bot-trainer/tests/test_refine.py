from dataclasses import replace
from pathlib import Path

import pytest
import torch

from deepcfr.cli import main
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import ACT_CHECK_CALL, ACT_FOLD, NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import load_policy, save_checkpoint
from deepcfr.refine import (
    EquilibriumConfig,
    OpponentPool,
    Refinement,
    minimax_pool_weights,
    policy_loss,
    refine_strategy,
    run_equilibrium,
)


def test_policy_gradient_favors_profitable_legal_actions_and_penalizes_drift() -> None:
    logits = torch.tensor([[0.0, 0.0, 10.0]], requires_grad=True)
    reference = torch.zeros_like(logits)
    legal = torch.tensor([[True, True, False]])
    advantages = torch.tensor([[-2.0, 2.0, 500.0]])
    policy_loss(logits, reference, legal, advantages, kl_weight=1.0).backward()
    torch.testing.assert_close(logits.grad, torch.tensor([[1.0, -1.0, 0.0]]))

    neutral = torch.zeros_like(advantages)
    drift = torch.tensor([[1.0, 0.0, 0.0]])
    assert policy_loss(logits, reference, legal, neutral, kl_weight=1.0) == 0
    assert policy_loss(drift, reference, legal, neutral, kl_weight=1.0) > 0
    prox = policy_loss(
        drift, reference, legal, neutral, kl_weight=0.0, prev_logits=reference, prox_weight=0.5
    )
    assert prox > 0
    assert (
        policy_loss(
            drift, reference, legal, neutral, kl_weight=0.0, prev_logits=drift, prox_weight=0.5
        )
        == 0
    )


def test_minimax_pool_weights_focus_on_active_challengers_and_shift_to_self_play_when_neutral() -> (
    None
):
    with pytest.raises(ValueError, match="at least one"):
        minimax_pool_weights([], self_floor=0.35)

    active = minimax_pool_weights([20.0, -5.0], self_floor=0.35)
    assert active[0] == pytest.approx(0.35)
    assert sum(active) == pytest.approx(1.0)
    assert active[1] > active[2] > 0.0

    neutral = minimax_pool_weights([-0.5, -4.0], self_floor=0.35)
    assert neutral[0] == pytest.approx(0.60)
    assert neutral[1] == pytest.approx(neutral[2])

    no_self = minimax_pool_weights([10.0, 0.0], self_floor=0.0)
    assert no_self[0] == 0.0
    assert no_self[1] > no_self[2] > 0.0


def test_refine_preserves_reference_and_advantage_and_writes_repeatable_strategy(
    tmp_path: Path,
) -> None:
    source = tmp_path / "source.pt"
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
    )
    save_checkpoint(
        source, strategy_net=net, advantage_net=net, config=NLHETrainConfig(), iteration=8
    )
    original = source.read_bytes()
    args = [
        "refine",
        "--checkpoint",
        str(source),
        "--device",
        "cpu",
        "--traversals",
        "60",
        "--batch-size",
        "12",
        "--out",
    ]
    with pytest.raises(ValueError, match="separate output"):
        main([*args, str(source)])
    outputs = [tmp_path / name for name in ("a.pt", "b.pt")]
    for path in outputs:
        main([*args, str(path)])
    a, meta = load_policy(outputs[0])
    for mode in ("response", "home-game"):
        alternative = tmp_path / f"{mode}.pt"
        main([*args, str(alternative), "--mode", mode])
        other, _ = load_policy(alternative)
        assert not torch.equal(other.model.head.weight, a.model.head.weight)
    assert source.read_bytes() == original
    b, _ = load_policy(outputs[1])
    advantage, _ = load_policy(outputs[0], mode="advantage")
    assert meta.iteration == 8
    torch.testing.assert_close(advantage.model.state_dict(), net.state_dict())
    torch.testing.assert_close(a.model.state_dict(), b.model.state_dict())
    assert not torch.equal(a.model.head.weight, net.head.weight)


def test_refine_rejects_empty_run_when_all_fold_to_traverser_in_big_blind(tmp_path: Path) -> None:
    source = tmp_path / "fold.pt"
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
    )
    with torch.no_grad():
        net.head.bias[ACT_FOLD] = 20
    save_checkpoint(
        source, strategy_net=net, advantage_net=net, config=NLHETrainConfig(), iteration=1
    )
    with pytest.raises(ValueError, match="no decisions"):
        main(
            [
                "refine",
                "--checkpoint",
                str(source),
                "--out",
                str(tmp_path / "out.pt"),
                "--device",
                "cpu",
                "--traversals",
                "1",
                "--seed",
                "1",
            ]
        )


def test_adversarial_round_keeps_target_and_attacker_frozen(tmp_path: Path) -> None:
    source, attacker, defense = (
        tmp_path / name for name in ("target.pt", "attack.pt", "defense.pt")
    )
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
    )
    save_checkpoint(
        source, strategy_net=net, advantage_net=net, config=NLHETrainConfig(), iteration=8
    )
    args = [
        "refine",
        "--checkpoint",
        str(source),
        "--device",
        "cpu",
        "--traversals",
        "120",
        "--batch-size",
        "12",
        "--preflop-weight",
        "1",
    ]
    original = source.read_bytes()
    main([*args, "--mode", "attack", "--out", str(attacker)])
    frozen = attacker.read_bytes()
    defend = [*args, "--mode", "defend", "--adversary", str(attacker)]
    with pytest.raises(ValueError, match="separate output"):
        main([*defend, "--out", str(attacker)])
    main([*defend, "--out", str(defense)])
    assert source.read_bytes() == original
    assert attacker.read_bytes() == frozen
    a, _ = load_policy(attacker)
    d, _ = load_policy(defense)
    assert not torch.equal(net.head.weight, a.model.head.weight)
    assert not torch.equal(net.head.weight, d.model.head.weight)
    assert not torch.equal(a.model.head.weight, d.model.head.weight)

    damped = tmp_path / "damped.pt"
    main([*defend, "--out", str(damped), "--defense-weight", "0.25"])
    partial, _ = load_policy(damped)
    torch.testing.assert_close(
        partial.model.head.weight,
        0.75 * net.head.weight + 0.25 * d.model.head.weight,
        rtol=0,
        atol=1e-7,
    )


def test_damping_only_applies_to_the_defender() -> None:
    with pytest.raises(ValueError, match="--defense-weight"):
        main(["refine", "--checkpoint", "in.pt", "--out", "out.pt", "--defense-weight", "0.25"])


@pytest.mark.parametrize(
    "options", [["--mode", "defend"], ["--mode", "attack", "--adversary", "a.pt"]]
)
def test_adversary_required_only_for_defense(options: list[str]) -> None:
    with pytest.raises(ValueError, match="--adversary"):
        main(["refine", "--checkpoint", "in.pt", "--out", "out.pt", *options])


def test_self_play_floor_validation() -> None:
    with pytest.raises(ValueError, match="--self-play-floor requires --mode defend"):
        main(["refine", "--checkpoint", "in.pt", "--out", "out.pt", "--self-play-floor", "0.35"])
    with pytest.raises(ValueError, match=r"--self-play-floor must be < 1\.0"):
        main(
            [
                "refine",
                "--checkpoint",
                "in.pt",
                "--out",
                "out.pt",
                "--mode",
                "defend",
                "--adversary",
                "a.pt",
                "--self-play-floor",
                "1.0",
            ]
        )


def test_opponent_pool_measures_challengers_and_focuses_on_the_stronger_exploiter() -> None:
    student, weak, strong = (torch.nn.Linear(1, 1) for _ in range(3))
    pool = OpponentPool(student, [weak, strong], self_floor=0.2, seed=42)

    # First two waves measure each challenger in order before adaptive sampling begins.
    assert pool.current_model() is weak
    pool.record_wave_ev(0.04)  # defenders win +0.04 BB/seat -> weak challenger EV = -20 BB/100
    pool.select_next()
    assert pool.current_model() is strong
    pool.record_wave_ev(-0.08)  # defenders lose -0.08 BB/seat -> strong challenger EV = +40 BB/100

    # EMA update on the strong challenger keeps its positive EV dominant; self-play ignores EV.
    pool.record_wave_ev(-0.04)  # +20 BB/100 -> EMA = 0.65 * 40 + 0.35 * 20 = +33 BB/100
    picks = {id(student): 0, id(weak): 0, id(strong): 0}
    for _ in range(200):
        pool.select_next()
        chosen = pool.current_model()
        picks[id(chosen)] += 1
        if chosen is student:
            pool.record_wave_ev(10.0)
    assert picks[id(student)] > 15
    assert picks[id(strong)] > 5 * picks[id(weak)]

    # In HU, -0.005 BB/defender equals +0.5 BB/100 (neutralized -> 60% self-play); 6-max is +2.5.
    hu_pool = OpponentPool(student, [weak], self_floor=0.2, seed=42, hu_pct=100)
    hu_pool.record_wave_ev(-0.005)
    hu_self = sum((hu_pool.select_next() or hu_pool.current_model() is student) for _ in range(300))
    assert hu_self > 140

    # In 3-5 max (harmonic scale 3600/13 ~= 277), -0.003 BB/defender is +0.83 BB/100 (neutralized).
    sh_pool = OpponentPool(student, [weak], self_floor=0.2, seed=42, shorthanded_pct=100)
    sh_pool.record_wave_ev(-0.003)
    sh_self = sum((sh_pool.select_next() or sh_pool.current_model() is student) for _ in range(300))
    assert sh_self > 140


def test_proximal_kl_limits_per_wave_policy_drift(tmp_path: Path) -> None:
    torch.manual_seed(0)
    source, no_prox, with_prox, cli_out = (
        tmp_path / name for name in ("start.pt", "no_prox.pt", "with_prox.pt", "cli.pt")
    )
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
    )
    save_checkpoint(
        source, strategy_net=net, advantage_net=net, config=NLHETrainConfig(), iteration=4
    )
    base_cfg = Refinement(
        traversals=24,
        batch_size=24,
        seed=7,
        lr=1e-2,
        kl_weight=0.025,
        mode="self-play",
        preflop_weight=1.0,
        minibatch_size=4,
    )
    refine_strategy(source, no_prox, replace(base_cfg, prox_weight=0.0), torch.device("cpu"))
    refine_strategy(source, with_prox, replace(base_cfg, prox_weight=5.0), torch.device("cpu"))
    unconstrained, _ = load_policy(no_prox)
    proximal, _ = load_policy(with_prox)
    drift_no_prox = (unconstrained.model.head.weight - net.head.weight).norm().item()
    drift_with_prox = (proximal.model.head.weight - net.head.weight).norm().item()
    assert 0.0 < drift_with_prox < drift_no_prox

    main(
        [
            "refine",
            "--checkpoint",
            str(source),
            "--device",
            "cpu",
            "--traversals",
            "24",
            "--batch-size",
            "12",
            "--prox-weight",
            "0.15",
            "--out",
            str(cli_out),
        ]
    )
    cli_payload = torch.load(cli_out, map_location="cpu", weights_only=True)
    assert cli_payload["refinement"]["prox_weight"] == 0.15


def test_multi_challenger_defense_records_pool_and_diverges_from_single_adversary(
    tmp_path: Path,
) -> None:
    source, caller, folder, single_out, pool_out = (
        tmp_path / name for name in ("start.pt", "caller.pt", "folder.pt", "single.pt", "pool.pt")
    )
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
    )
    save_checkpoint(
        source, strategy_net=net, advantage_net=net, config=NLHETrainConfig(), iteration=4
    )
    for path, action in ((caller, ACT_CHECK_CALL), (folder, ACT_FOLD)):
        opp = NLHEDeepCFRNet(
            NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
        )
        with torch.no_grad():
            opp.head.bias[action] = 20.0
        save_checkpoint(
            path, strategy_net=opp, advantage_net=opp, config=NLHETrainConfig(), iteration=4
        )
    shared = [
        "refine",
        "--mode",
        "defend",
        "--checkpoint",
        str(source),
        "--adversary",
        str(caller),
        "--device",
        "cpu",
        "--traversals",
        "48",
        "--batch-size",
        "6",
        "--preflop-weight",
        "1",
        "--seed",
        "7",
    ]
    main([*shared, "--out", str(single_out)])
    main([*shared, "--adversary", str(folder), "--self-play-floor", "0.4", "--out", str(pool_out)])
    single_pol, _ = load_policy(single_out)
    pool_pol, meta = load_policy(pool_out)
    assert meta.iteration == 4
    assert not torch.equal(pool_pol.model.head.weight, single_pol.model.head.weight)
    payload = torch.load(pool_out, map_location="cpu", weights_only=True)
    assert payload["refinement"]["adversaries"] == (str(caller), str(folder))
    assert payload["refinement"]["self_play_floor"] == 0.4


def test_equilibrium_grows_challenger_pool_and_anneals_schedule_across_rounds(
    tmp_path: Path,
) -> None:
    source = tmp_path / "start.pt"
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
    )
    save_checkpoint(
        source, strategy_net=net, advantage_net=net, config=NLHETrainConfig(), iteration=4
    )
    out_dir = tmp_path / "eq"
    main(
        [
            "equilibrium",
            "--checkpoint",
            str(source),
            "--out-dir",
            str(out_dir),
            "--device",
            "cpu",
            "--rounds",
            "2",
            "--attack-traversals",
            "24",
            "--defend-traversals",
            "48",
            "--batch-size",
            "6",
            "--lr",
            "0.0001",
            "--lr-decay",
            "0.5",
            "--kl-base",
            "0.02",
            "--kl-step",
            "0.01",
            "--prox-weight",
            "0.15",
            "--self-play-floor",
            "0.4",
            "--hu-pct",
            "50",
            "--shorthanded-pct",
            "25",
            "--seed",
            "7",
        ]
    )
    c1, c2 = out_dir / "challenger_r01.pt", out_dir / "challenger_r02.pt"
    d1_path, d2_path = out_dir / "defender_r01.pt", out_dir / "defender_r02.pt"
    d1_meta = torch.load(d1_path, map_location="cpu", weights_only=True)["refinement"]
    d2_meta = torch.load(d2_path, map_location="cpu", weights_only=True)["refinement"]
    assert d1_meta["adversaries"] == (str(c1),)
    assert d2_meta["adversaries"] == (str(c1), str(c2))
    assert d1_meta["kl_weight"] == pytest.approx(0.02)
    assert d2_meta["kl_weight"] == pytest.approx(0.03)
    assert d1_meta["lr"] == pytest.approx(1e-4)
    assert d2_meta["lr"] == pytest.approx(5e-5)
    assert d2_meta["prox_weight"] == pytest.approx(0.15)
    assert d2_meta["self_play_floor"] == pytest.approx(0.4)
    assert d2_meta["hu_pct"] == 50
    assert d2_meta["shorthanded_pct"] == 25

    d1, _ = load_policy(d1_path)
    d2, _ = load_policy(d2_path)
    latest, meta = load_policy(out_dir / "latest.pt")
    assert meta.iteration == 4
    assert not torch.equal(d1.model.head.weight, net.head.weight)
    assert not torch.equal(d2.model.head.weight, d1.model.head.weight)
    torch.testing.assert_close(latest.model.state_dict(), d2.model.state_dict())

    quiet_dir = tmp_path / "eq_quiet"
    quiet_latest = run_equilibrium(
        source,
        quiet_dir,
        EquilibriumConfig(rounds=1, attack_traversals=12, defend_traversals=24, batch_size=6),
        torch.device("cpu"),
    )
    assert quiet_latest == quiet_dir / "latest.pt"
    assert quiet_latest.is_file()


def test_per_format_equilibrium_trains_separate_pools_and_warms_up_hu_kl(tmp_path: Path) -> None:
    torch.manual_seed(0)
    source = tmp_path / "start.pt"
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
    )
    with torch.no_grad():
        net.bet_fc1.weight[:, -1].zero_()
    save_checkpoint(
        source, strategy_net=net, advantage_net=net, config=NLHETrainConfig(), iteration=4
    )
    out_dir = tmp_path / "per_fmt"
    main(
        [
            "equilibrium",
            "--checkpoint",
            str(source),
            "--out-dir",
            str(out_dir),
            "--device",
            "cpu",
            "--rounds",
            "3",
            "--attack-traversals",
            "12",
            "--defend-traversals",
            "24",
            "--hu-attack-traversals",
            "12",
            "--hu-defend-traversals",
            "12",
            "--batch-size",
            "6",
            "--kl-base",
            "0.025",
            "--kl-step",
            "0.005",
            "--hu-kl-warmup",
            "0.005",
            "--prox-weight",
            "0.15",
            "--seed",
            "7",
        ]
    )
    metas = [
        torch.load(out_dir / f"defender_r0{r}.pt", map_location="cpu", weights_only=True)[
            "refinement"
        ]
        for r in (1, 2, 3)
    ]
    assert metas[0]["hu_kl_weight"] == pytest.approx(0.005)
    assert metas[1]["hu_kl_weight"] == pytest.approx(0.0175)
    assert metas[2]["hu_kl_weight"] == pytest.approx(0.035)
    assert len(metas[2]["adversaries"]) == 3 and len(metas[2]["hu_adversaries"]) == 3
    assert metas[2]["adv_samples"] > 0 and metas[2]["hu_adv_samples"] > 0
    latest, _ = load_policy(out_dir / "latest.pt")
    assert float(latest.model.bet_fc1.weight[:, -1].detach().norm()) > 0.0

    with pytest.raises(ValueError, match="set together"):
        run_equilibrium(
            source,
            tmp_path / "bad1",
            EquilibriumConfig(hu_attack_traversals=12, hu_defend_traversals=0),
            torch.device("cpu"),
        )
    with pytest.raises(ValueError, match="cannot be combined"):
        run_equilibrium(
            source,
            tmp_path / "bad2",
            EquilibriumConfig(hu_attack_traversals=12, hu_defend_traversals=12, hu_pct=25),
            torch.device("cpu"),
        )
