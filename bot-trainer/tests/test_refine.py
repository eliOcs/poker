from dataclasses import replace
from pathlib import Path

import pytest
import torch

from deepcfr.cli import main
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import ACT_FOLD, NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import load_policy, save_checkpoint
from deepcfr.refine import Refinement, policy_loss, refine_strategy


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
    assert (
        policy_loss(
            drift, reference, legal, neutral, kl_weight=0.0, prev_logits=reference, prox_weight=0.5
        )
        > 0
    )
    assert (
        policy_loss(
            drift, reference, legal, neutral, kl_weight=0.0, prev_logits=drift, prox_weight=0.5
        )
        == 0
    )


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


def test_proximal_kl_limits_per_wave_policy_drift(tmp_path: Path) -> None:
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
        traversals=96,
        batch_size=24,
        seed=7,
        lr=1e-3,
        kl_weight=0.025,
        mode="self-play",
        preflop_weight=1.0,
        minibatch_size=4,
    )
    refine_strategy(source, no_prox, replace(base_cfg, prox_weight=0.0), torch.device("cpu"))
    refine_strategy(source, with_prox, replace(base_cfg, prox_weight=2.0), torch.device("cpu"))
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
