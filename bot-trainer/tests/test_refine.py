from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main
from deepcfr.features import LEGAL_ACTION_OFFSET, NLHE_FEATURE_DIM, SCALAR_OFFSET
from deepcfr.games.abstraction import ACT_CHECK_CALL, ACT_FOLD, ACT_RAISE_SMALL, NUM_ACTIONS
from deepcfr.native import stream_policy_rollouts
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import load_policy, save_checkpoint
from deepcfr.refine import (
    OpponentPool,
    Refinement,
    apply_wave_update,
    make_predictor,
    minimax_pool_weights,
    neurd_policy_loss,
    policy_loss,
    refine_strategy,
)
from deepcfr.training_reservoirs import compute_infoset_regret_scale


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


def test_neurd_policy_loss_revives_collapsed_actions_and_clamps_dead_losers() -> None:
    collapsed = torch.tensor([[0.0, -10.0, 5.0]], requires_grad=True)
    legal = torch.tensor([[True, True, False]])
    adv = torch.tensor([[0.0, 1.0, 500.0]])
    neurd_policy_loss(collapsed, collapsed.detach(), legal, adv, kl_weight=0.0).backward()
    torch.testing.assert_close(collapsed.grad, torch.tensor([[0.25, -0.25, 0.0]]))

    dead_loser = torch.tensor([[0.0, -1.39, -6.9]], requires_grad=True)
    all_legal = torch.tensor([[True, True, True]])
    bias_adv = torch.tensor([[0.0, 0.01, -1.5]])
    neurd_policy_loss(
        dead_loser, dead_loser.detach(), all_legal, bias_adv, kl_weight=0.0
    ).backward()
    torch.testing.assert_close(
        dead_loser.grad, torch.tensor([[0.0025, -0.0025, 0.0]]), rtol=0, atol=1e-6
    )

    drift = torch.tensor([[1.0, 0.0, 0.0]], requires_grad=True)
    ref = torch.zeros_like(drift)
    neutral = torch.zeros_like(drift)
    neurd_policy_loss(drift, ref, legal, neutral, kl_weight=1.0).backward()
    assert drift.grad is not None
    assert float(drift.grad[0, 0]) > 0.0 > float(drift.grad[0, 1])
    assert float(drift.grad[0, 2]) == 0.0

    prox_drift = torch.tensor([[1.0, 0.0, 0.0]], requires_grad=True)
    neurd_policy_loss(
        prox_drift, ref, legal, neutral, kl_weight=0.0, prev_logits=ref, prox_weight=0.5
    ).backward()
    assert prox_drift.grad is not None
    assert float(prox_drift.grad[0, 0]) > 0.0 > float(prox_drift.grad[0, 1])

    no_prox = torch.tensor([[1.0, 0.0, 0.0]], requires_grad=True)
    neurd_policy_loss(
        no_prox, ref, legal, neutral, kl_weight=0.0, prev_logits=ref, prox_weight=0.0
    ).backward()
    torch.testing.assert_close(no_prox.grad, torch.zeros_like(no_prox))


def test_infoset_regret_scale_reduces_deep_stack_compression_with_smaller_stack_weight() -> None:
    feats = np.zeros((1, NLHE_FEATURE_DIM), dtype=np.float32)
    feats[0, SCALAR_OFFSET + 0] = np.log1p(4.0) / 5.0
    feats[0, SCALAR_OFFSET + 4] = np.log1p(99.0) / 5.0
    default_scale = float(compute_infoset_regret_scale(feats)[0])
    defend_scale = float(compute_infoset_regret_scale(feats, stack_weight=0.15)[0])
    assert default_scale == pytest.approx(13.949874, rel=1e-4)
    assert defend_scale == pytest.approx(6.984962, rel=1e-4)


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


def test_defend_wave_uses_standard_kl_mmd_for_hu_and_neurd_for_multiway() -> None:
    torch.manual_seed(0)
    base = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
    )
    with torch.no_grad():
        base.head.weight.zero_()
        base.head.bias.zero_()
        base.head.bias[ACT_CHECK_CALL] = -10.0

    feats = np.zeros((1, NLHE_FEATURE_DIM), dtype=np.float32)
    feats[0, SCALAR_OFFSET + 0] = np.log1p(4.0) / 5.0
    feats[0, SCALAR_OFFSET + 4] = np.log1p(99.0) / 5.0
    masks = np.zeros((1, NUM_ACTIONS), dtype=np.bool_)
    masks[0, [ACT_FOLD, ACT_CHECK_CALL]] = True
    regrets = np.zeros((1, NUM_ACTIONS), dtype=np.float32)
    regrets[0, ACT_CHECK_CALL] = 10.0
    wave = (feats, masks, regrets)

    def step(cfg: Refinement) -> torch.Tensor:
        anchor = NLHEDeepCFRNet(
            NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
        )
        anchor.load_state_dict(base.state_dict())
        student = NLHEDeepCFRNet(
            NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
        )
        student.load_state_dict(base.state_dict())
        opt = torch.optim.SGD(student.parameters(), lr=1.0)
        rng = torch.Generator(device="cpu").manual_seed(0)
        apply_wave_update(
            wave, student, anchor, None, opt, None, cfg, torch.device("cpu"), rng, amp=False
        )
        return student.head.bias.detach().clone()

    base_cfg = Refinement(
        traversals=1,
        batch_size=1,
        seed=0,
        lr=1.0,
        kl_weight=0.0,
        mode="self-play",
        preflop_weight=1.0,
        minibatch_size=1,
    )
    std_bias = step(base_cfg)
    hu_bias = step(replace(base_cfg, mode="defend", adversaries=("a.pt",), hu_pct=100))
    hu_neurd_bias = step(
        replace(base_cfg, mode="defend", adversaries=("a.pt",), hu_pct=100, hu_neurd=True)
    )
    multiway_bias = step(replace(base_cfg, mode="defend", adversaries=("a.pt",), hu_pct=0))

    torch.testing.assert_close(hu_bias, std_bias, rtol=0, atol=0)
    torch.testing.assert_close(hu_neurd_bias, multiway_bias, rtol=0, atol=0)
    assert float(multiway_bias[ACT_CHECK_CALL] - hu_bias[ACT_CHECK_CALL]) > 0.1

    with torch.no_grad():
        base.head.bias[ACT_CHECK_CALL] = -3.0
    pruned = make_predictor(torch.device("cpu"), amp=False)(base, feats, masks)
    unpruned = make_predictor(torch.device("cpu"), amp=False, prob_cutoff=0.0)(base, feats, masks)
    assert pruned[0, ACT_CHECK_CALL] == 0.0
    assert 0.01 < unpruned[0, ACT_CHECK_CALL] < 0.10


def test_stream_policy_rollouts_respects_custom_stack_range_and_sizing_jitter() -> None:
    def root_open_sizes_and_stacks(sizing_jitter_pct: int) -> tuple[list[float], list[float]]:
        stacks_bb: list[float] = []
        open_sizes_bb: list[float] = []

        def record_root(f: np.ndarray, m: np.ndarray) -> np.ndarray:
            if not stacks_bb:
                stacks_bb.extend(np.expm1(f[:, SCALAR_OFFSET + 3] * 5.0).tolist())
                open_sizes_bb.extend(
                    np.expm1(f[:, LEGAL_ACTION_OFFSET + ACT_RAISE_SMALL * 2 + 1] * 5.0).tolist()
                )
            choices = np.where(m[:, ACT_FOLD], ACT_FOLD, ACT_CHECK_CALL)
            return np.eye(m.shape[1], dtype=np.float32)[choices]

        stream_policy_rollouts(
            record_root,
            lambda _w: None,
            num_traversals=60,
            batch_size=60,
            seed=11,
            min_stack_bb=5.0,
            max_stack_bb=10.0,
            sizing_jitter_pct=sizing_jitter_pct,
        )
        return stacks_bb, open_sizes_bb

    stacks_bb, canonical_opens = root_open_sizes_and_stacks(0)
    assert stacks_bb
    assert min(stacks_bb) >= 4.95
    assert max(stacks_bb) <= 10.05
    assert canonical_opens == pytest.approx([2.5] * len(canonical_opens), abs=0.02)

    _, jittered_opens = root_open_sizes_and_stacks(100)
    assert min(jittered_opens) < 2.2
    assert max(jittered_opens) > 2.6
