import pytest
import torch

from deepcfr.cli import main as cli_main

_SPOT = [
    *(
        [
            "solve-turn",
            "--board",
            "Qd8s2dQc",
            "--pot",
            "10",
            "--stack",
            "10",
            "--bets",
            "1",
            "--device",
            "cpu",
        ]
    ),
    *("--oop", "QQ, AKs, 54s:0.5", "--ip", "88, AK, JTs"),
]


def _rows(out: str) -> dict[str, list[str]]:
    table = out[out.index("hand ") :].splitlines()
    return {cells[0]: cells[1:] for cells in map(str.split, table)}


def test_solve_turn_prints_how_each_hand_answers_a_line(capsys: pytest.CaptureFixture[str]) -> None:
    cli_main([*_SPOT, "--iters", "30", "--after", "check", "all-in"])
    out = capsys.readouterr().out
    assert "of the 10 pot on average" in out
    assert "Out of position after check all-in (happens" in out
    rows = _rows(out)
    assert rows["hand"] == ["share", "fold", "call"]
    assert rows.keys() == {"hand", "all", "QQ", "AKs", "54s"}
    assert rows["QQ"][1:] == ["0%", "100%"]
    assert rows["54s"][1:] == ["100%", "0%"]


def test_solve_turn_can_show_exact_hands_and_only_legal_sizes(
    capsys: pytest.CaptureFixture[str],
) -> None:
    cli_main([*_SPOT, "--iters", "1", "--each-suit"])
    rows = _rows(capsys.readouterr().out)
    assert rows["hand"] == ["share", "check", "all-in"]
    assert "QsQh" in rows
    assert "QdQs" not in rows


def test_solve_turn_refuses_lines_that_end_the_turn_or_never_happen(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with pytest.raises(SystemExit, match="'check' does not lead to a decision"):
        cli_main([*_SPOT, "--iters", "1", "--after", "check", "check"])
    nuts_always_call = ["--oop", "AK", "--ip", "QsQh", "--iters", "40"]
    with pytest.raises(SystemExit, match="almost never plays"):
        cli_main([*_SPOT, *nuts_always_call, "--after", "all-in"])
    capsys.readouterr()


@pytest.mark.parametrize(
    ("option", "value", "message"),
    [
        ("--board", "Qd8s2d", "4 different cards"),
        ("--board", "QdQd2d3d", "4 different cards"),
        ("--board", "Zd8s2d3d", "4 different cards"),
        ("--oop", "AK:2", "between 0 and 1"),
    ],
)
def test_solve_turn_explains_unreadable_input(
    option: str, value: str, message: str, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit):
        cli_main([*_SPOT, option, value])
    assert message in capsys.readouterr().err


_FLOP = [
    "solve-flop",
    "--board",
    "Qd8s2d",
    "--pot",
    "10",
    "--stack",
    "10",
    "--bets",
    "--device",
    "cpu",
    "--iters",
    "1",
]


def test_solve_flop_prints_how_each_hand_answers_a_line(
    capsys: pytest.CaptureFixture[str],
) -> None:
    cli_main([*_FLOP, "--oop", "QQ, 54s", "--ip", "88, AK", "--after", "check"])
    out = capsys.readouterr().out
    assert "In position after check (happens" in out
    rows = _rows(out)
    assert rows["hand"] == ["share", "check", "all-in"]
    assert rows.keys() == {"hand", "all", "88", "AKs", "AKo"}


def test_solving_suggests_fewer_sizes_when_the_gpu_is_too_small(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def too_big(*_args: object, **_kwargs: object) -> None:
        raise torch.OutOfMemoryError

    monkeypatch.setattr(torch, "zeros", too_big)
    with pytest.raises(SystemExit, match="fewer --bets or --raises"):
        cli_main(_SPOT)
