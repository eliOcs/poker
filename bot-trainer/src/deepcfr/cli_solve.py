"""CLI subcommands that solve one heads-up flop or turn and print how to play each hand."""

from __future__ import annotations

import argparse
from collections import defaultdict
from collections.abc import Callable
from functools import partial

import numpy as np
import torch

from deepcfr.cli_args import parse_torch_device, positive_float, positive_int
from deepcfr.games.cards import format_card, parse_card
from deepcfr.games.hand_range import hand_class, parse_range
from deepcfr.pbs import (
    JointSolution,
    RiverTree,
    flop_valid_opp_mass,
    propagate_reaches,
    solve_flop_pay115,
    solve_flop_turn_river,
    solve_turn_pay115,
    solve_turn_river,
    turn_valid_opp_mass,
)

_PLAYERS = ("Out of position", "In position")


def _parse_board(example: str, raw: str) -> np.ndarray:
    try:
        cards = {parse_card(raw[i : i + 2]) for i in range(0, len(raw), 2)}
    except (KeyError, ValueError):
        cards = set()
    if 2 * len(cards) != len(raw) or len(raw) != len(example):
        count = len(example) // 2
        raise argparse.ArgumentTypeError(
            f"needs {count} different cards like {example}, not {raw!r}"
        )
    return np.array(sorted(cards), dtype=np.int32)


def _range_arg(raw: str) -> np.ndarray:
    try:
        return parse_range(raw)
    except ValueError as e:
        raise argparse.ArgumentTypeError(str(e)) from e


def _actions(
    tree: RiverTree, node: int, bets: list[float], raises: list[float]
) -> dict[str, tuple[int, int]]:
    """Legal actions by name, each with its position in the strategy and the node it leads to."""
    decision = tree.nodes[node]
    facing_bet = decision.children[0] in tree.fold_ids
    sizes = (
        [f"raise{f * 100:g}" for f in raises] if facing_bet else [f"bet{f * 100:g}" for f in bets]
    )
    names = [*(("fold", "call") if facing_bet else ("check",)), *sizes, "all-in"]
    assert decision.legal is not None
    legal = decision.legal[0].tolist()
    return {
        name: (a, child)
        for a, (name, child) in enumerate(zip(names, decision.children, strict=False))
        if legal[a]
    }


def _follow_line(
    tree: RiverTree, args: argparse.Namespace
) -> tuple[int, dict[str, tuple[int, int]]]:
    node, actions = 0, _actions(tree, 0, args.bets, args.raises)
    for step in args.after:
        node = actions[step][1] if step in actions else -1
        if node not in tree.decision_ids:
            raise SystemExit(
                f"--after: {step!r} does not lead to a decision here ({', '.join(actions)})"
            )
        actions = _actions(tree, node, args.bets, args.raises)
    return node, actions


def _print_strategy(
    names: list[str], strategy: np.ndarray, weights: np.ndarray, labels: list[str]
) -> None:
    rows: dict[str, list[int]] = defaultdict(list)
    for hand in np.flatnonzero(weights > 1e-4 * weights.max())[::-1]:
        rows[labels[hand]].append(int(hand))
    print("  ".join([f"{'hand':6}", f"{'share':>6}", *(f"{n:>8}" for n in names)]))
    everything = list(range(len(weights)))
    for label, hands in [("all", everything), *rows.items()]:
        share = weights[hands].sum()
        played = (strategy[:, hands] * weights[hands]).sum(axis=1) / share
        cells = [f"{share / weights.sum():6.1%}", *(f"{p:8.0%}" for p in played)]
        print("  ".join([f"{label:6}", *cells]))


def _solve(args: argparse.Namespace, ranges: list[torch.Tensor]) -> JointSolution:
    if len(args.board) == 3:
        solve = solve_flop_pay115 if args.fast else solve_flop_turn_river
    else:
        solve = solve_turn_pay115 if args.fast else solve_turn_river
    try:
        return solve(
            args.board,
            args.stack / args.pot,
            *ranges,
            iters=args.iters,
            bet_fractions=tuple(args.bets),
            raise_fractions=tuple(args.raises),
        )
    except torch.OutOfMemoryError:
        raise SystemExit("Not enough GPU memory: try fewer --bets or --raises") from None


def _cmd_solve(args: argparse.Namespace) -> None:
    live = np.setdiff1d(np.arange(52), args.board)
    low, high = (live[k] for k in np.triu_indices(len(live), 1))
    ranges = [torch.from_numpy(w[low, high]).to(args.device) for w in (args.oop, args.ip)]
    sol = _solve(args, ranges)
    print(
        f"{_PLAYERS[0]} wins {args.pot * (0.5 + sol.ev_p0):.2f} of the {args.pot:g} pot on average. "
        f"A perfect opponent would win {sol.exploitability:.2%} of the pot from this solution."
    )
    node, actions = _follow_line(sol.tree, args)
    reaches = [
        propagate_reaches(sol.tree, sol.strategies, (r / r.sum())[None], p)
        for p, r in enumerate(ranges)
    ]
    player = sol.tree.nodes[node].actor

    opponents = flop_valid_opp_mass if len(args.board) == 3 else turn_valid_opp_mass

    def dealt(at: int) -> torch.Tensor:
        return (reaches[player][at] * opponents(reaches[1 - player][at]))[0]

    frequency = float(dealt(node).sum() / dealt(0).sum())
    line = " ".join(args.after)
    if frequency < 1e-3:
        raise SystemExit(f"The solution almost never plays {line}, so has no useful strategy there")
    seat = _PLAYERS[player]
    print(f"\n{seat} after {line} (happens {frequency:.1%} of the time):" if line else f"\n{seat}:")
    combos = list(zip(high.tolist(), low.tolist(), strict=True))
    labels = [
        format_card(a) + format_card(b) if args.each_suit else hand_class(a, b) for a, b in combos
    ]
    strategy = sol.strategies[node][0, [a for a, _ in actions.values()]]
    _print_strategy(list(actions), strategy.cpu().numpy(), dealt(node).cpu().numpy(), labels)


def _add_spot_arguments(
    p: argparse.ArgumentParser,
    example_board: str,
    bets: list[float],
    raises: list[float],
    default_dev: str,
) -> None:
    board = partial(_parse_board, example_board)
    p.add_argument("--board", type=board, required=True, help=f"Such as {example_board}")
    p.add_argument("--pot", type=positive_float, required=True)
    p.add_argument("--stack", type=positive_float, required=True, help="Chips behind per player")
    p.add_argument("--oop", type=_range_arg, required=True, help="Such as 'TT+, AJs+, KQo:0.5'")
    p.add_argument("--ip", type=_range_arg, required=True)
    p.add_argument("--after", nargs="+", default=[], help="Actions so far, such as check bet75")
    p.add_argument("--each-suit", action="store_true", help="Show exact hands, not AKs or AKo")
    sizes = "Pot fractions on every street, besides all-in; none by leaving it empty"
    p.add_argument("--bets", type=positive_float, nargs="*", default=bets, help=sizes)
    p.add_argument("--raises", type=positive_float, nargs="*", default=raises, help=sizes)
    p.add_argument("--iters", type=positive_int, default=250)
    p.add_argument(
        "--fast",
        action="store_true",
        help="Use K-bucket pay115 river continuations (much faster, lower GPU memory)",
    )
    p.add_argument("--device", type=parse_torch_device, default=default_dev)
    p.set_defaults(func=_cmd_solve)


def register_solve_commands(
    add_parser: Callable[..., argparse.ArgumentParser], default_dev: str
) -> None:
    """Register the commands that solve a spot to study."""
    turn = add_parser("solve-turn", help="Solve one HU turn with its rivers and print the strategy")
    _add_spot_arguments(turn, "Qd8s2dQc", [0.5, 1.0], [1.0], default_dev)
    flop = add_parser("solve-flop", help="Solve one HU flop with its turns and rivers (minutes)")
    _add_spot_arguments(flop, "Qd8s2d", [0.75], [], default_dev)
