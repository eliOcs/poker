"""GPU-batched 169-class HU Preflop DCFR+ solver backed by PreflopCFVNet."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch

from .preflop_cfv_net import PreflopCFVNet
from .preflop_oracle import (
    PREFLOP_CLASS_COUNTS,
    PREFLOP_CLASSES,
    PREFLOP_COMBO_CLASS,
    PREFLOP_COMBOS,
    preflop_valid_opp_mass,
)
from .river_solver import propagate_reaches, regret_match
from .river_tree import NEAR_ALL_IN_FRAC, RiverNode, RiverTree

_UNI_CLASS_PROBS = (PREFLOP_CLASS_COUNTS / float(PREFLOP_COMBOS)).astype(np.float32)


def _build_disjoint_matrix() -> np.ndarray:
    basis = np.zeros((PREFLOP_CLASSES, PREFLOP_COMBOS), dtype=np.float32)
    basis[PREFLOP_COMBO_CLASS, np.arange(PREFLOP_COMBOS)] = (
        1.0 / PREFLOP_CLASS_COUNTS[PREFLOP_COMBO_CLASS]
    )
    vo = preflop_valid_opp_mass(torch.from_numpy(basis)).numpy()
    first = [int(np.flatnonzero(g == PREFLOP_COMBO_CLASS)[0]) for g in range(PREFLOP_CLASSES)]
    return vo[:, first].T.copy()


PREFLOP_DISJOINT_MATRIX = _build_disjoint_matrix()


@dataclass(frozen=True, slots=True)
class PreflopSolveResult:
    """169-class DCFR+ equilibrium for a batch of HU Preflop games (p0=BB, p1=SB/BTN)."""

    cfv_p0: torch.Tensor
    cfv_p1: torch.Tensor
    ev_p0_bb: torch.Tensor
    ev_p1_bb: torch.Tensor
    root_strategy: torch.Tensor
    avg_strategies: dict[int, torch.Tensor]
    action_labels: dict[int, tuple[str, ...]]
    valid_mass: torch.Tensor
    tree: RiverTree
    m0_root: torch.Tensor
    m1_root: torch.Tensor


class _PreflopTreeBuilder:
    def __init__(
        self,
        stack_bb: torch.Tensor,
        open_sizes: tuple[float, ...],
        iso_sizes: tuple[float, ...],
        raise_mults: tuple[float, ...],
        max_raises: int,
    ) -> None:
        self.st, self.opens, self.isos = stack_bb, open_sizes, iso_sizes
        self.mults, self.max_r = raise_mults, max_raises
        self.ones = torch.ones_like(stack_bb, dtype=torch.bool)
        self.nodes: list[RiverNode] = []
        self.dec_ids: list[int] = []
        self.fold_ids: list[int] = []
        self.sd_ids: list[int] = []
        self.labels: dict[int, tuple[str, ...]] = {}

    def _term(self, is_fold: bool, actor: int, stakes: torch.Tensor) -> int:
        nid = len(self.nodes)
        self.nodes.append(RiverNode("fold" if is_fold else "showdown", actor, (), None, stakes))
        (self.fold_ids if is_fold else self.sd_ids).append(nid)
        return nid

    def _dec(
        self, actor: int, ch: list[int], lg: list[torch.Tensor], lbl: list[str], nid: int
    ) -> int:
        self.nodes[nid] = RiverNode("decision", actor, tuple(ch), torch.stack(lg, dim=1), None)
        self.labels[nid] = tuple(lbl)
        return nid

    def _alloc(self, actor: int) -> int:
        nid = len(self.nodes)
        self.nodes.append(RiverNode("decision", actor, (), None, None))
        self.dec_ids.append(nid)
        return nid

    def _raises(
        self,
        actor: int,
        c0: torch.Tensor,
        c1: torch.Tensor,
        sizes: tuple[float, ...],
        prefix: str,
        raises: int,
        can_r: torch.Tensor,
        out: tuple[list[int], list[torch.Tensor], list[str]],
    ) -> None:
        ch, lg, lbl = out
        opp_c = c1 if actor == 0 else c0
        for val in sizes:
            nc = opp_c * val if prefix == "raise" else torch.full_like(self.st, float(val))
            lg.append(can_r & (nc < NEAR_ALL_IN_FRAC * self.st))
            nc_c = torch.minimum(nc, self.st)
            ch.append(
                self._facing(
                    1 - actor, nc_c if actor == 0 else c0, c1 if actor == 0 else nc_c, raises
                )
            )
            lbl.append(f"{prefix}_{val:g}{'x' if prefix == 'raise' else ''}")
        lg.append(can_r)
        ch.append(
            self._facing(
                1 - actor, self.st if actor == 0 else c0, c1 if actor == 0 else self.st, self.max_r
            )
        )
        lbl.append("all_in")

    def add_root(self) -> int:
        nid, c_one = self._alloc(1), torch.ones_like(self.st)
        out = (
            [self._term(True, 0, torch.full_like(self.st, 0.5)), self._bb_opt(c_one)],
            [self.ones, self.ones],
            ["fold", "limp"],
        )
        self._raises(1, c_one, c_one, self.opens, "open", 1, self.ones, out)
        return self._dec(1, *out, nid)

    def _bb_opt(self, c_one: torch.Tensor) -> int:
        nid = self._alloc(0)
        out = ([self._term(False, -1, c_one)], [self.ones], ["check"])
        self._raises(0, c_one, c_one, self.isos, "iso", 1, self.ones, out)
        return self._dec(0, *out, nid)

    def _facing(self, actor: int, c0: torch.Tensor, c1: torch.Tensor, raises: int) -> int:
        nid = self._alloc(actor)
        c_act, c_opp = (c0, c1) if actor == 0 else (c1, c0)
        out = (
            [self._term(True, 1 - actor, c_act), self._term(False, -1, c_opp)],
            [self.ones, self.ones],
            ["fold", "call"],
        )
        if raises < self.max_r:
            self._raises(actor, c0, c1, self.mults, "raise", raises + 1, c_opp < self.st, out)
        return self._dec(actor, *out, nid)


def build_preflop_tree(
    stack_bb: torch.Tensor,
    *,
    open_sizes_bb: tuple[float, ...] = (2.0, 2.5),
    iso_sizes_bb: tuple[float, ...] = (3.5,),
    raise_mults: tuple[float, ...] = (3.0,),
    max_raises: int = 4,
) -> tuple[RiverTree, dict[int, tuple[str, ...]]]:
    """Build a batched HU Preflop tree (SB=p1 acts first, BB=p0 acts second) for stack_bb > 1."""
    if stack_bb.ndim != 1 or stack_bb.numel() == 0 or not bool((stack_bb > 1.0).all().item()):
        raise ValueError("stack_bb must be a non-empty 1D tensor of values strictly > 1.0 BB")
    if max_raises < 1:
        raise ValueError(f"max_raises must be >= 1, got {max_raises}")
    st = stack_bb.to(dtype=torch.float32)
    b = _PreflopTreeBuilder(st, open_sizes_bb, iso_sizes_bb, raise_mults, max_raises)
    b.add_root()
    tree = RiverTree(
        tuple(b.nodes),
        tuple(b.dec_ids),
        tuple(b.fold_ids),
        tuple(b.sd_ids),
        int(st.shape[0]),
        st.device,
    )
    return tree, b.labels


def _req(t: torch.Tensor | None) -> torch.Tensor:
    assert t is not None
    return t


def _build_tables(
    tree: RiverTree, stack_bb: torch.Tensor
) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
    sd_st = torch.stack([_req(tree.nodes[nid].stakes) for nid in tree.showdown_ids], dim=0)
    flop_pot = 2.0 * sd_st
    spr = (stack_bb[None, :] - sd_st).clamp_min(0.0) / flop_pot
    sd_ctx = torch.stack(
        [
            torch.log1p(spr) / 4.6,
            spr / (1.0 + spr),
            1.0 / (1.0 + spr),
            spr.clamp_max(100.0) / 100.0,
        ],
        dim=-1,
    ).reshape(len(tree.showdown_ids) * tree.batch_size, 4)
    fold_st = torch.stack([_req(tree.nodes[nid].stakes) for nid in tree.fold_ids], dim=0)
    disj = torch.as_tensor(PREFLOP_DISJOINT_MATRIX, dtype=torch.float32, device=stack_bb.device)
    return disj, sd_ctx, flop_pot.reshape(-1), fold_st


def _eval_terminals(
    tree: RiverTree,
    tables: tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor],
    leaf_net: PreflopCFVNet,
    m0_n: list[torch.Tensor],
    m1_n: list[torch.Tensor],
    player: int,
) -> dict[int, torch.Tensor]:
    disj, sd_ctx, flop_pot, fold_st = tables
    opp = m1_n if player == 0 else m0_n
    fold_opp = torch.stack([opp[nid] for nid in tree.fold_ids], dim=0)
    signs = torch.tensor(
        [1.0 if tree.nodes[nid].actor == player else -1.0 for nid in tree.fold_ids],
        dtype=fold_opp.dtype,
        device=fold_opp.device,
    )[:, None]
    fvals = (signs * fold_st)[:, :, None] * (fold_opp @ disj)
    vals = {nid: fvals[i] for i, nid in enumerate(tree.fold_ids)}

    t_sd, bsz = len(tree.showdown_ids), tree.batch_size
    m0_sd = torch.stack([m0_n[nid] for nid in tree.showdown_ids], dim=0).reshape(
        t_sd * bsz, PREFLOP_CLASSES
    )
    m1_sd = torch.stack([m1_n[nid] for nid in tree.showdown_ids], dim=0).reshape(
        t_sd * bsz, PREFLOP_CLASSES
    )
    vo1, vo0 = m1_sd @ disj, m0_sd @ disj
    s0, s1 = m0_sd.sum(dim=1, keepdim=True), m1_sd.sum(dim=1, keepdim=True)
    uni = torch.as_tensor(_UNI_CLASS_PROBS, dtype=m0_sd.dtype, device=m0_sd.device)[None].expand_as(
        m0_sd
    )
    m0_u = torch.where(s0 > 1e-30, m0_sd / s0.clamp_min(1e-30), uni)
    m1_u = torch.where(s1 > 1e-30, m1_sd / s1.clamp_min(1e-30), uni)
    cw0, cw1 = m0_sd * vo1, m1_sd * vo0
    use_cw = cw0.sum(dim=1, keepdim=True) > 1e-12 * s0 * s1
    with torch.no_grad():
        v0, v1 = leaf_net(
            sd_ctx, m0_u, m1_u, torch.where(use_cw, cw0, m0_u), torch.where(use_cw, cw1, m1_u)
        )
    svals = (flop_pot[:, None] * (v0 if player == 0 else v1) * (vo1 if player == 0 else vo0)).view(
        t_sd, bsz, PREFLOP_CLASSES
    )
    for i, nid in enumerate(tree.showdown_ids):
        vals[nid] = svals[i]
    return vals


def _eval_cfv(
    tree: RiverTree,
    tables: tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor],
    leaf_net: PreflopCFVNet,
    strats: dict[int, torch.Tensor],
    roots: tuple[torch.Tensor, torch.Tensor],
    player: int,
    *,
    br: bool = False,
) -> torch.Tensor:
    vals = _eval_terminals(
        tree,
        tables,
        leaf_net,
        propagate_reaches(tree, strats, roots[0], 0),
        propagate_reaches(tree, strats, roots[1], 1),
        player,
    )
    for nid in reversed(tree.decision_ids):
        node = tree.nodes[nid]
        cs = torch.stack([vals[cid] for cid in node.children], dim=1)
        if node.actor != player:
            vals[nid] = cs.sum(dim=1)
        elif br:
            vals[nid] = (
                cs.masked_fill(~_req(node.legal)[:, :, None], float("-inf")).max(dim=1).values
            )
        else:
            vals[nid] = (strats[nid] * cs).sum(dim=1)
    return vals[0]


def _dcfr_step(
    tree: RiverTree,
    tables: tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor],
    leaf_net: PreflopCFVNet,
    regrets: dict[int, torch.Tensor],
    strat_sums: dict[int, torch.Tensor],
    cur: dict[int, torch.Tensor],
    roots: tuple[torch.Tensor, torch.Tensor],
    player: int,
    iter_idx: int,
) -> None:
    m0_n = propagate_reaches(tree, cur, roots[0], 0)
    m1_n = propagate_reaches(tree, cur, roots[1], 1)
    my_n = m0_n if player == 0 else m1_n
    vals = _eval_terminals(tree, tables, leaf_net, m0_n, m1_n, player)
    pos_disc, strat_w = (iter_idx**1.5) / (iter_idx**1.5 + 1.0), float(iter_idx * iter_idx)
    for nid in reversed(tree.decision_ids):
        node = tree.nodes[nid]
        cs = torch.stack([vals[cid] for cid in node.children], dim=1)
        if node.actor != player:
            vals[nid] = cs.sum(dim=1)
            continue
        nv, legal = (cur[nid] * cs).sum(dim=1), _req(node.legal)
        vals[nid] = nv
        regrets[nid] = (
            regrets[nid] * pos_disc + (cs - nv[:, None, :]) * legal[:, :, None]
        ).clamp_min(0.0)
        strat_sums[nid] = strat_sums[nid] + (strat_w * my_n[nid][:, None, :] * cur[nid])
        cur[nid] = regret_match(regrets[nid], legal)


def solve_preflop_pbs(
    stack_bb: torch.Tensor,
    leaf_net: PreflopCFVNet,
    *,
    reach_p0: torch.Tensor | None = None,
    reach_p1: torch.Tensor | None = None,
    iters: int = 128,
    open_sizes_bb: tuple[float, ...] = (2.0, 2.5),
    iso_sizes_bb: tuple[float, ...] = (3.5,),
    raise_mults: tuple[float, ...] = (3.0,),
    max_raises: int = 4,
    device: torch.device | None = None,
) -> PreflopSolveResult:
    """Solve a batch of HU Preflop games (169-class exact card removal) with DCFR+."""
    if iters < 1:
        raise ValueError(f"iters must be >= 1, got {iters}")
    dev = device if device is not None else stack_bb.device
    st = stack_bb.to(dev, dtype=torch.float32)
    tree, labels = build_preflop_tree(
        st,
        open_sizes_bb=open_sizes_bb,
        iso_sizes_bb=iso_sizes_bb,
        raise_mults=raise_mults,
        max_raises=max_raises,
    )
    tables, bsz = _build_tables(tree, st), tree.batch_size
    uni = torch.as_tensor(_UNI_CLASS_PROBS, dtype=torch.float32, device=dev)[None].expand(bsz, -1)
    m0 = uni.clone() if reach_p0 is None else reach_p0.to(dev, dtype=torch.float32)
    m1 = uni.clone() if reach_p1 is None else reach_p1.to(dev, dtype=torch.float32)
    if m0.shape != (bsz, PREFLOP_CLASSES) or m1.shape != (bsz, PREFLOP_CLASSES):
        raise ValueError(f"Expected 169-class reaches of shape ({bsz}, {PREFLOP_CLASSES})")
    m0 = m0 / m0.sum(1, keepdim=True).clamp_min(1e-30)
    m1 = m1 / m1.sum(1, keepdim=True).clamp_min(1e-30)
    net = leaf_net.to(dev).eval()
    regrets = {
        nid: torch.zeros((bsz, len(tree.nodes[nid].children), PREFLOP_CLASSES), device=dev)
        for nid in tree.decision_ids
    }
    ssums = {nid: torch.zeros_like(t) for nid, t in regrets.items()}
    cur = {
        nid: regret_match(regrets[nid], _req(tree.nodes[nid].legal)) for nid in tree.decision_ids
    }
    for t in range(1, iters + 1):
        _dcfr_step(tree, tables, net, regrets, ssums, cur, (m0, m1), 0, t)
        _dcfr_step(tree, tables, net, regrets, ssums, cur, (m0, m1), 1, t)

    avg = {nid: regret_match(ssums[nid], _req(tree.nodes[nid].legal)) for nid in tree.decision_ids}
    cfv0 = _eval_cfv(tree, tables, net, avg, (m0, m1), 0)
    cfv1 = _eval_cfv(tree, tables, net, avg, (m0, m1), 1)
    vm = (m0 * (m1 @ tables[0])).sum(dim=1).clamp_min(1e-30)
    ev0, ev1 = (m0 * cfv0).sum(1) / vm, (m1 * cfv1).sum(1) / vm
    return PreflopSolveResult(cfv0, cfv1, ev0, ev1, avg[0], avg, labels, vm, tree, m0, m1)


def preflop_exploitability(
    result: PreflopSolveResult, stack_bb: torch.Tensor, leaf_net: PreflopCFVNet
) -> torch.Tensor:
    """Compute depth-limited Nash exploitability in BB/hand for each solved HU Preflop game."""
    dev = result.cfv_p0.device
    tables = _build_tables(result.tree, stack_bb.to(dev, dtype=torch.float32))
    net, roots = leaf_net.to(dev).eval(), (result.m0_root, result.m1_root)
    br0 = _eval_cfv(result.tree, tables, net, result.avg_strategies, roots, 0, br=True)
    br1 = _eval_cfv(result.tree, tables, net, result.avg_strategies, roots, 1, br=True)
    return 0.5 * ((roots[0] * br0).sum(1) + (roots[1] * br1).sum(1)) / result.valid_mass
