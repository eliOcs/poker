from pathlib import Path

import pytest
import torch

from deepcfr.cli import main
from deepcfr.equilibrium import EquilibriumConfig, run_equilibrium
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import load_policy, save_checkpoint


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
            "3",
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
            "--min-stack-bb",
            "5",
            "--max-stack-bb",
            "50",
            "--sizing-jitter-pct",
            "30",
            "--seed",
            "7",
        ]
    )
    c1, c2, c3 = (out_dir / f"challenger_r0{r}.pt" for r in (1, 2, 3))
    d1_path, d2_path, d3_path = (out_dir / f"defender_r0{r}.pt" for r in (1, 2, 3))
    d1_meta = torch.load(d1_path, map_location="cpu", weights_only=True)["refinement"]
    d2_meta = torch.load(d2_path, map_location="cpu", weights_only=True)["refinement"]
    d3_meta = torch.load(d3_path, map_location="cpu", weights_only=True)["refinement"]
    assert d1_meta["adversaries"] == (str(c1),)
    assert d2_meta["adversaries"] == (str(c1), str(c2))
    assert d3_meta["adversaries"] == (str(c1), str(c2), str(c3))
    assert [d1_meta["hu_neurd"], d2_meta["hu_neurd"], d3_meta["hu_neurd"]] == [False, False, True]
    assert d1_meta["kl_weight"] == pytest.approx(0.02)
    assert d2_meta["kl_weight"] == pytest.approx(0.03)
    assert d1_meta["lr"] == pytest.approx(1e-4)
    assert d2_meta["lr"] == pytest.approx(5e-5)
    assert d2_meta["prox_weight"] == pytest.approx(0.15)
    assert d2_meta["self_play_floor"] == pytest.approx(0.4)
    assert d2_meta["hu_pct"] == 50
    assert d2_meta["shorthanded_pct"] == 25
    assert d2_meta["min_stack_bb"] == pytest.approx(5.0)
    assert d2_meta["max_stack_bb"] == pytest.approx(50.0)
    assert d2_meta["sizing_jitter_pct"] == 30

    d1, _ = load_policy(d1_path)
    d2, _ = load_policy(d2_path)
    d3, _ = load_policy(d3_path)
    latest, meta = load_policy(out_dir / "latest.pt")
    assert meta.iteration == 4
    assert not torch.equal(d1.model.head.weight, net.head.weight)
    assert not torch.equal(d2.model.head.weight, d1.model.head.weight)
    torch.testing.assert_close(latest.model.state_dict(), d3.model.state_dict())

    quiet_dir = tmp_path / "eq_quiet"
    quiet_latest = run_equilibrium(
        source,
        quiet_dir,
        EquilibriumConfig(rounds=1, attack_traversals=12, defend_traversals=24, batch_size=6),
        torch.device("cpu"),
    )
    assert quiet_latest == quiet_dir / "latest.pt"
    assert quiet_latest.is_file()


def test_per_format_equilibrium_trains_separate_pools_and_warms_up_kl(tmp_path: Path) -> None:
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
            "--shorthanded-attack-traversals",
            "12",
            "--shorthanded-defend-traversals",
            "12",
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
            "--shorthanded-kl-warmup",
            "0.007",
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
    assert metas[0]["shorthanded_kl_weight"] == pytest.approx(0.007)
    assert metas[0]["sizing_jitter_pct"] == 25
    assert [m["hu_neurd"] for m in metas] == [False, False, True]
    assert [m["shorthanded_neurd"] for m in metas] == [True, True, True]
    assert metas[1]["shorthanded_kl_weight"] == pytest.approx(0.0185)
    assert metas[2]["shorthanded_kl_weight"] == pytest.approx(0.035)
    assert len(metas[2]["adversaries"]) == 3
    assert len(metas[2]["shorthanded_adversaries"]) == 3
    assert len(metas[2]["hu_adversaries"]) == 3
    assert metas[2]["adv_samples"] > 0
    assert metas[2]["shorthanded_adv_samples"] > 0
    assert metas[2]["hu_adv_samples"] > 0
    latest, _ = load_policy(out_dir / "latest.pt")
    assert float(latest.model.bet_fc1.weight[:, -1].detach().norm()) > 0.0

    for bad_cfg, msg in (
        (EquilibriumConfig(hu_attack_traversals=12, hu_defend_traversals=0), "set together"),
        (
            EquilibriumConfig(hu_attack_traversals=12, hu_defend_traversals=12, hu_pct=25),
            "combined",
        ),
        (
            EquilibriumConfig(shorthanded_attack_traversals=12, shorthanded_defend_traversals=0),
            "set together",
        ),
        (
            EquilibriumConfig(
                shorthanded_attack_traversals=12,
                shorthanded_defend_traversals=12,
                shorthanded_pct=25,
            ),
            "combined",
        ),
    ):
        with pytest.raises(ValueError, match=msg):
            run_equilibrium(source, tmp_path / "bad", bad_cfg, torch.device("cpu"))
