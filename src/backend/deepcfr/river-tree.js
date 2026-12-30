import { FLOP_COMBOS, RIVER_COMBOS, TURN_COMBOS } from "./river-ranges.js";
import {
  buildRaiseCandidates,
  canReopenAtBet,
  computeBetTransition,
  filterDistinctRaiseTargets,
  minRaiseToAmount,
  roundHalfEven,
  seatAtOffset,
  seatStack,
} from "./state.js";
import { at } from "./at.js";

/**
 * @typedef {import("../poker/types.js").Cents} Cents
 * @typedef {import("./state.js").ActionRecord} ActionRecord
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {0 | 1 | 2} RiverPlayer
 * @typedef {readonly [SeatIndex, SeatIndex, SeatIndex]} ThreeSeats
 * @typedef {readonly [SeatIndex, SeatIndex] | ThreeSeats} RiverSeats
 * @typedef {readonly [Cents, Cents]} RiverCentsPair
 * @typedef {readonly [Cents, Cents, Cents]} RiverCentsTriple
 * @typedef {readonly [number, number, number]} ThreeContribs
 * @typedef {readonly [boolean, boolean, boolean]} ThreeFolded
 * @typedef {readonly [RiverActionStatus, RiverActionStatus, RiverActionStatus]} ThreeStatuses
 * @typedef {{ kind: "unacted" } | { kind: "acted", atBet: Cents }} RiverActionStatus
 * @typedef {{ kind: "fold" } | { kind: "call" } | { kind: "raise", to: Cents }} TreeAction
 * @typedef {{ kind: "fold", arity: 2, winner: 0 | 1, contribs: readonly [number, number] } | { kind: "fold", arity: 3, winner: RiverPlayer, contribs: ThreeContribs }} FoldNode
 * @typedef {{ kind: "showdown", arity: 2, contribs: readonly [number, number], effRemRatio: number } | { kind: "showdown", arity: 3, foldedPlayer: RiverPlayer | undefined, contribs: ThreeContribs }} ShowdownNode
 * @typedef {{ kind: "decision", player: RiverPlayer, children: [RiverNode, ...RiverNode[]], regrets: Float32Array, stratSum: Float32Array, isTarget: boolean }} DecisionNode
 * @typedef {FoldNode | ShowdownNode | DecisionNode} RiverNode
 * @typedef {{ arity: 2, player: 0 | 1, bets: RiverCentsPair, rems: RiverCentsPair, folded: readonly [boolean, boolean], statuses: readonly [RiverActionStatus, RiverActionStatus], lastRaiseSize: Cents, raises: number, histIdx: number } | { arity: 3, player: RiverPlayer, bets: RiverCentsTriple, rems: RiverCentsTriple, folded: ThreeFolded, statuses: ThreeStatuses, lastRaiseSize: Cents, raises: number, histIdx: number }} NodeCursor
 * @typedef {import("./river-ranges.js").ComboCount} ComboCount
 * @typedef {{ street: 3, actingSeat: SeatIndex, seats: readonly [SeatIndex, SeatIndex], pot0: Cents, stacks0: RiverCentsPair } | { street: 3, actingSeat: SeatIndex, seats: ThreeSeats, pot0: Cents, stacks0: RiverCentsTriple }} RiverSubgameInfo
 * @typedef {{ street: 2, actingSeat: SeatIndex, seats: readonly [SeatIndex, SeatIndex], pot0: Cents, stacks0: RiverCentsPair }} TurnSubgameInfo
 * @typedef {{ street: 1, actingSeat: SeatIndex, seats: readonly [SeatIndex, SeatIndex], pot0: Cents, stacks0: RiverCentsPair }} FlopSubgameInfo
 * @typedef {RiverSubgameInfo | TurnSubgameInfo | FlopSubgameInfo} SubgameInfo
 * @typedef {{ viewer: SeatIndex, street: 1 | 2, seats: readonly [SeatIndex, SeatIndex], pot0: Cents, stacks0: RiverCentsPair }} CompletedStreetInfo
 * @typedef {{ node: DecisionNode, matchIdx: number }} PathStep
 */

/** @type {readonly [0, 1]} */
export const RIVER_PLAYERS_HU = [0, 1];
/** @type {readonly [0, 1, 2]} */
export const RIVER_PLAYERS_MW = [0, 1, 2];
const MAX_OFF_PATH_RAISES_HU = 2;
const MAX_OFF_PATH_RAISES_MW = 1;
const MAX_ON_PATH_RAISES = 4;
const NEAR_DUPLICATE_RAISE_RATIO = 0.22;

/** @param {number} idx @returns {RiverPlayer} */
function playerAt(idx) {
  return at(RIVER_PLAYERS_MW, idx);
}

/** @param {NLHEState} state @param {1 | 2 | 3} street @returns {RiverSeats | undefined} */
function findRiverEntrySeats(state, street) {
  /** @type {Set<SeatIndex>} */
  const foldedPreRiver = new Set();
  for (const rec of state.history) {
    if (rec.street < street && rec.action.kind === "fold")
      foldedPreRiver.add(rec.seat);
  }
  /** @type {SeatIndex[]} */
  const entered = [];
  for (let off = 1; off <= state.numSeats; off += 1) {
    const seat = seatAtOffset(state, state.button + off);
    if (state.initialStacks[seat] > 0 && !foldedPreRiver.has(seat)) {
      entered.push(seat);
    }
  }
  if (entered.length === 2) return [at(entered, 0), at(entered, 1)];
  if (entered.length === 3)
    return [at(entered, 0), at(entered, 1), at(entered, 2)];
  return undefined;
}

/** @param {NLHEState} state @param {SeatIndex} actingSeat @param {ThreeSeats} seats @returns {RiverSubgameInfo | undefined} */
function buildThreeWayInfo(state, actingSeat, seats) {
  const [s0, s1, s2] = seats;
  const p0 = state.streetBets[s0];
  const p1 = state.streetBets[s1];
  const p2 = state.streetBets[s2];
  const pot0 = state.pot - p0 - p1 - p2;
  /** @type {RiverCentsTriple} */
  const stacks0 = [
    seatStack(state.seats[s0]) + p0,
    seatStack(state.seats[s1]) + p1,
    seatStack(state.seats[s2]) + p2,
  ];
  return stacks0.every((s) => s > 0)
    ? { street: 3, actingSeat, seats, pot0, stacks0 }
    : undefined;
}

/** @param {NLHEState} state @param {SeatIndex} actingSeat @param {readonly [SeatIndex, SeatIndex]} seats */
function buildTwoWayState(state, actingSeat, seats) {
  const paid0 = state.streetBets[seats[0]];
  const paid1 = state.streetBets[seats[1]];
  const pot0 = state.pot - paid0 - paid1;
  /** @type {RiverCentsPair} */
  const stacks0 = [
    seatStack(state.seats[seats[0]]) + paid0,
    seatStack(state.seats[seats[1]]) + paid1,
  ];
  return { actingSeat, seats, pot0, stacks0 };
}

/** @param {NLHEState} state @returns {RiverSubgameInfo | undefined} */
export function identifyRiverSubgame(state) {
  const seats = findRiverEntrySeats(state, 3);
  if (!seats || state.phase.kind !== "active") return undefined;
  return seats.length === 3
    ? buildThreeWayInfo(state, state.phase.actingSeat, seats)
    : { street: 3, ...buildTwoWayState(state, state.phase.actingSeat, seats) };
}

/** @param {NLHEState} state @returns {TurnSubgameInfo | undefined} */
export function identifyTurnSubgame(state) {
  if (state.street !== 2 || state.phase.kind !== "active") return undefined;
  const seats = findRiverEntrySeats(state, 2);
  if (!seats || seats.length !== 2) return undefined;
  return {
    street: 2,
    ...buildTwoWayState(state, state.phase.actingSeat, seats),
  };
}

/** @param {NLHEState} state @returns {FlopSubgameInfo | undefined} */
export function identifyFlopSubgame(state) {
  if (state.street !== 1 || state.phase.kind !== "active") return undefined;
  const seats = findRiverEntrySeats(state, 1);
  if (!seats || seats.length !== 2) return undefined;
  return {
    street: 1,
    ...buildTwoWayState(state, state.phase.actingSeat, seats),
  };
}

/** @param {NLHEState} state @param {1 | 2} street @returns {CompletedStreetInfo | undefined} */
export function computeHuCompletedStreetInfo(state, street) {
  if (state.street <= street || state.phase.kind !== "active") return undefined;
  const seats = findRiverEntrySeats(state, street);
  if (seats?.length !== 2) return undefined;
  const [s0, s1] = seats;
  let pot0 = state.pot;
  /** @type {[Cents, Cents]} */
  const stacks0 = [seatStack(state.seats[s0]), seatStack(state.seats[s1])];
  for (const { seat, street: recStreet, action } of state.history) {
    if (recStreet < street || action.kind === "fold") continue;
    const paid = Math.round(action.amountBb * state.bigBlind);
    pot0 -= paid;
    stacks0[seat === s0 ? 0 : 1] += paid;
  }
  return { viewer: state.phase.actingSeat, street, seats, pot0, stacks0 };
}

/**
 * @param {Cents} currentBet
 * @param {Cents} potAfterCall
 * @param {Cents} allInTo
 * @param {Cents} bigBlind
 * @param {number} raises
 * @param {boolean} offPath
 * @param {1 | 2 | 3} street
 * @returns {Cents[]}
 */
function rawRaiseTargets(
  currentBet,
  potAfterCall,
  allInTo,
  bigBlind,
  raises,
  offPath,
  street,
) {
  if (!offPath) {
    return [
      ...buildRaiseCandidates(
        street,
        raises,
        currentBet,
        potAfterCall,
        bigBlind,
      ).values(),
    ];
  }
  if (currentBet === 0) {
    return [currentBet + roundHalfEven(0.65 * potAfterCall)];
  }
  if (allInTo > currentBet + roundHalfEven(1.8 * potAfterCall)) {
    return [currentBet + roundHalfEven(0.85 * potAfterCall)];
  }
  return [];
}

/**
 * @param {Cents} currentBet
 * @param {Cents} lastRaiseSize
 * @param {Cents} potAfterCall
 * @param {Cents} bigBlind
 * @param {Cents} seatBet
 * @param {Cents} stack
 * @param {number} raises
 * @param {boolean} offPath
 * @param {1 | 2 | 3} street
 * @returns {Cents[]}
 */
function buildRiverRaiseSizes(
  currentBet,
  lastRaiseSize,
  potAfterCall,
  bigBlind,
  seatBet,
  stack,
  raises,
  offPath,
  street,
) {
  const allInTo = seatBet + stack;
  const minRaiseTo = minRaiseToAmount(currentBet, lastRaiseSize, bigBlind);
  if (allInTo <= minRaiseTo) return [allInTo];

  const entries = rawRaiseTargets(
    currentBet,
    potAfterCall,
    allInTo,
    bigBlind,
    raises,
    offPath,
    street,
  ).map((rawTo, idx) => ({ key: idx, rawTo }));
  const accepted = filterDistinctRaiseTargets(
    entries,
    minRaiseTo,
    seatBet,
    stack,
    bigBlind,
  ).map((entry) => entry.raiseTo);
  accepted.push(allInTo);
  return accepted;
}

/** @param {TreeAction} act */
function actionOrderKey(act) {
  if (act.kind === "fold") return 0;
  return act.kind === "call" ? 1 : 2;
}

/** @param {TreeAction[]} actions @param {Cents} obsTo @param {Cents} allInTo */
function findNearDuplicateRaise(actions, obsTo, allInTo) {
  const [nearest] = actions
    .filter((a) => a.kind === "raise")
    .filter((a) => a.to < allInTo)
    .sort((a, b) => Math.abs(a.to - obsTo) - Math.abs(b.to - obsTo));
  if (!nearest) return undefined;
  const maxGap = NEAR_DUPLICATE_RAISE_RATIO * Math.max(nearest.to, obsTo);
  return Math.abs(nearest.to - obsTo) <= maxGap ? nearest : undefined;
}

/**
 * @param {TreeAction[]} actions
 * @param {ActionRecord} obs
 * @param {Cents} allInTo
 */
function ensureObservedRaise(actions, obs, allInTo) {
  if (obs.action.kind !== "raise") return;
  const obsTo = obs.action.to;
  if (actions.some((a) => a.kind === "raise" && a.to === obsTo)) return;
  const nearDuplicate = findNearDuplicateRaise(actions, obsTo, allInTo);
  if (nearDuplicate) actions.splice(actions.indexOf(nearDuplicate), 1);
  actions.push({ kind: "raise", to: obsTo });
  actions.sort((a, b) => {
    const d = actionOrderKey(a) - actionOrderKey(b);
    if (d !== 0) return d;
    // Only raises share an order key.
    return (
      /** @type {{ kind: "raise", to: Cents }} */ (a).to -
      /** @type {{ kind: "raise", to: Cents }} */ (b).to
    );
  });
}

/** @param {NodeCursor} cur */
function maxCursorBet(cur) {
  let maxBet = 0;
  for (const bet of cur.bets) if (bet > maxBet) maxBet = bet;
  return maxBet;
}

/** @param {NodeCursor} cur */
function hasOtherLiveChips(cur) {
  return cur.rems.some(
    (rem, q) => q !== cur.player && !cur.folded[q] && rem > 0,
  );
}

/** @param {LegalAction[]} targetLegal @returns {TreeAction[]} */
function legalActionsToTree(targetLegal) {
  return targetLegal.map((la) =>
    la.kind === "fold"
      ? { kind: "fold" }
      : la.kind === "checkCall"
        ? { kind: "call" }
        : { kind: "raise", to: la.raiseTo },
  );
}

/** @param {RiverActionStatus} status @param {Cents} currentBet @param {Cents} bigBlind */
function canStatusReopen(status, currentBet, bigBlind) {
  return canReopenAtBet(
    status.kind === "acted" ? status.atBet : undefined,
    currentBet,
    bigBlind,
  );
}

/** @typedef {{ street: 1 | 2 | 3, comboCount: ComboCount, pot0: Cents, bigBlind: Cents, isThreeWay: boolean, riverHist: ActionRecord[], targetLegal: LegalAction[] }} TreeEnv */

/** @param {TreeEnv} env */
function maxOffRaises(env) {
  return env.isThreeWay ? MAX_OFF_PATH_RAISES_MW : MAX_OFF_PATH_RAISES_HU;
}

/** @param {NodeCursor} cur @param {Cents} currentBet @param {TreeEnv} env @param {boolean} offPath @param {TreeAction[]} actions */
function appendRaiseActions(cur, currentBet, env, offPath, actions) {
  const myBet = at(cur.bets, cur.player);
  const myRem = at(cur.rems, cur.player);
  const myStatus = at(cur.statuses, cur.player);
  const toCall = Math.max(0, currentBet - myBet);
  const maxRaises = offPath ? maxOffRaises(env) : MAX_ON_PATH_RAISES;
  const canRaise =
    canStatusReopen(myStatus, currentBet, env.bigBlind) &&
    myRem > toCall &&
    hasOtherLiveChips(cur) &&
    cur.raises < maxRaises;
  if (!canRaise) return;
  let sumBets = 0;
  for (const bet of cur.bets) sumBets += bet;
  const potAfterCall = env.pot0 + sumBets + Math.min(toCall, myRem);
  for (const to of buildRiverRaiseSizes(
    currentBet,
    cur.lastRaiseSize,
    potAfterCall,
    env.bigBlind,
    myBet,
    myRem,
    cur.raises,
    offPath || env.isThreeWay,
    env.street,
  )) {
    actions.push({ kind: "raise", to });
  }
}

/** @param {NodeCursor} cur @param {TreeEnv} env @returns {TreeAction[]} */
function actionsForNode(cur, env) {
  if (cur.histIdx === env.riverHist.length)
    return legalActionsToTree(env.targetLegal);
  const currentBet = maxCursorBet(cur);
  const offPath = cur.histIdx < 0;
  /** @type {TreeAction[]} */
  const actions = [];
  if (currentBet > at(cur.bets, cur.player)) actions.push({ kind: "fold" });
  actions.push({ kind: "call" });
  appendRaiseActions(cur, currentBet, env, offPath, actions);
  if (!offPath) {
    const allInTo = at(cur.bets, cur.player) + at(cur.rems, cur.player);
    ensureObservedRaise(actions, at(env.riverHist, cur.histIdx), allInTo);
  }
  return actions;
}

/** @param {ActionRecord | undefined} obs @param {RiverPlayer} actor @param {Map<SeatIndex, RiverPlayer>} seatToPlayer @param {TreeAction} act */
function matchesObservedAction(obs, actor, seatToPlayer, act) {
  if (!obs || seatToPlayer.get(obs.seat) !== actor) return false;
  if (obs.action.kind === "fold" && act.kind === "fold") return true;
  if (obs.action.kind === "call" && act.kind === "call") return true;
  return (
    obs.action.kind === "raise" &&
    act.kind === "raise" &&
    obs.action.to === act.to
  );
}

/** @param {RiverPlayer} prev @param {RiverCentsTriple} bets @param {RiverCentsTriple} rems @param {ThreeFolded} folded @param {ThreeStatuses} statuses @returns {RiverPlayer | undefined} */
function findNextThreeWayActor(prev, bets, rems, folded, statuses) {
  const live = RIVER_PLAYERS_MW.filter((q) => !folded[q]);
  const withChips = live.filter((q) => rems[q] > 0);
  if (live.length <= 1 || withChips.length === 0) return undefined;
  const maxBet = Math.max(bets[0], bets[1], bets[2]);
  if (withChips.length === 1) {
    const sole = at(withChips, 0);
    return bets[sole] < maxBet ? sole : undefined;
  }
  const order = [playerAt((prev + 1) % 3), playerAt((prev + 2) % 3)];
  return order.find(
    (q) =>
      !folded[q] &&
      rems[q] > 0 &&
      (statuses[q].kind === "unacted" || bets[q] < maxBet),
  );
}

/** @param {Extract<NodeCursor, { arity: 3 }>} cur @param {TreeAction} act @param {number} nextHistIdx @param {Cents} pot0 @returns {{ kind: "terminal", node: FoldNode | ShowdownNode } | { kind: "continue", cursor: NodeCursor }} */
function applyThreeWayAction(cur, act, nextHistIdx, pot0) {
  const p = cur.player;
  /** @type {Cents} */
  const curBet = maxCursorBet(cur);
  /** @type {[Cents, Cents, Cents]} */
  const bets = [...cur.bets];
  /** @type {[Cents, Cents, Cents]} */
  const rems = [...cur.rems];
  /** @type {[boolean, boolean, boolean]} */
  const folded = [...cur.folded];
  /** @type {[RiverActionStatus, RiverActionStatus, RiverActionStatus]} */
  const statuses = [...cur.statuses];
  let lastRaiseSize = cur.lastRaiseSize;
  let raises = cur.raises;
  if (act.kind === "fold") {
    folded[p] = true;
    statuses[p] = { kind: "acted", atBet: curBet };
  } else {
    const tr = computeBetTransition(
      curBet,
      cur.bets[p],
      cur.rems[p],
      lastRaiseSize,
      raises,
      act,
    );
    bets[p] = tr.newBet;
    rems[p] = tr.newRem;
    lastRaiseSize = tr.lastRaiseSize;
    raises = tr.raisesThisStreet;
    statuses[p] = { kind: "acted", atBet: tr.newCurrentBet };
  }
  const next = findNextThreeWayActor(p, bets, rems, folded, statuses);
  if (next !== undefined) {
    return {
      kind: "continue",
      cursor: {
        ...cur,
        player: next,
        bets,
        rems,
        folded,
        statuses,
        lastRaiseSize,
        raises,
        histIdx: nextHistIdx,
      },
    };
  }
  /** @type {ThreeContribs} */
  const contribs = [bets[0] / pot0, bets[1] / pot0, bets[2] / pot0];
  const live = RIVER_PLAYERS_MW.filter((q) => !folded[q]);
  /** @type {FoldNode | ShowdownNode} */
  const node =
    live.length === 1
      ? { kind: "fold", arity: 3, winner: at(live, 0), contribs }
      : {
          kind: "showdown",
          arity: 3,
          foldedPlayer: RIVER_PLAYERS_MW.find((q) => folded[q]),
          contribs,
        };
  return { kind: "terminal", node };
}

/** @param {NodeCursor} cur @param {TreeAction} act @param {number} nextHistIdx @param {Cents} pot0 @returns {{ kind: "terminal", node: FoldNode | ShowdownNode } | { kind: "continue", cursor: NodeCursor }} */
function applyCursorAction(cur, act, nextHistIdx, pot0) {
  if (cur.arity === 3) return applyThreeWayAction(cur, act, nextHistIdx, pot0);
  const p = cur.player;
  /** @type {0 | 1} */
  const nextPlayer = p === 0 ? 1 : 0;
  if (act.kind === "fold") {
    return {
      kind: "terminal",
      node: {
        kind: "fold",
        arity: 2,
        winner: nextPlayer,
        contribs: [cur.bets[0] / pot0, cur.bets[1] / pot0],
      },
    };
  }
  const currentBet = maxCursorBet(cur);
  /** @type {[Cents, Cents]} */
  const bets = [cur.bets[0], cur.bets[1]];
  /** @type {[Cents, Cents]} */
  const rems = [cur.rems[0], cur.rems[1]];
  /** @type {[RiverActionStatus, RiverActionStatus]} */
  const statuses = [cur.statuses[0], cur.statuses[1]];
  const tr = computeBetTransition(
    currentBet,
    cur.bets[p],
    cur.rems[p],
    cur.lastRaiseSize,
    cur.raises,
    act,
  );
  bets[p] = tr.newBet;
  rems[p] = tr.newRem;
  statuses[p] = { kind: "acted", atBet: tr.newCurrentBet };
  const nextMustAct =
    rems[nextPlayer] > 0 &&
    (statuses[nextPlayer].kind === "unacted" ||
      bets[nextPlayer] < tr.newCurrentBet);
  if (nextMustAct) {
    return {
      kind: "continue",
      cursor: {
        arity: 2,
        player: nextPlayer,
        bets,
        rems,
        folded: [false, false],
        statuses,
        lastRaiseSize: tr.lastRaiseSize,
        raises: tr.raisesThisStreet,
        histIdx: nextHistIdx,
      },
    };
  }
  return {
    kind: "terminal",
    node: {
      kind: "showdown",
      arity: 2,
      contribs: [bets[0] / pot0, bets[1] / pot0],
      effRemRatio: Math.min(rems[0], rems[1]) / pot0,
    },
  };
}

/** @param {NLHEState} state @param {SubgameInfo | CompletedStreetInfo} info @param {LegalAction[]} targetLegal */
function buildStreetTree(state, info, targetLegal) {
  /** @type {TreeEnv} */
  const env = {
    street: info.street,
    comboCount:
      info.street === 1
        ? FLOP_COMBOS
        : info.street === 2
          ? TURN_COMBOS
          : RIVER_COMBOS,
    pot0: info.pot0,
    bigBlind: state.bigBlind,
    isThreeWay: info.seats.length === 3,
    riverHist: state.history.filter((h) => h.street === info.street),
    targetLegal,
  };
  /** @type {Map<SeatIndex, RiverPlayer>} */
  const seatToPlayer = new Map(
    info.seats.map((seat, idx) => [seat, playerAt(idx)]),
  );
  /** @type {DecisionNode | undefined} */
  let targetNode;
  /** @type {PathStep[]} */
  const pathSteps = [];

  /** @param {NodeCursor} cur @returns {DecisionNode} */
  function buildNode(cur) {
    const isTarget = cur.histIdx === env.riverHist.length;
    const actions = actionsForNode(cur, env);
    const obs =
      cur.histIdx >= 0 && cur.histIdx < env.riverHist.length
        ? at(env.riverHist, cur.histIdx)
        : undefined;
    const matchIdx = actions.findIndex((act) =>
      matchesObservedAction(obs, cur.player, seatToPlayer, act),
    );
    const children = actions.map((act, idx) => {
      const nextHistIdx = idx === matchIdx ? cur.histIdx + 1 : -1;
      const step = applyCursorAction(cur, act, nextHistIdx, env.pot0);
      return step.kind === "terminal" ? step.node : buildNode(step.cursor);
    });
    // Every decision can at least check or call.
    const nonEmptyChildren = /** @type {[RiverNode, ...RiverNode[]]} */ (
      children
    );
    /** @type {DecisionNode} */
    const node = {
      kind: "decision",
      player: cur.player,
      children: nonEmptyChildren,
      regrets: new Float32Array(nonEmptyChildren.length * env.comboCount),
      stratSum: new Float32Array(nonEmptyChildren.length * env.comboCount),
      isTarget,
    };
    if (isTarget) targetNode = node;
    if (obs) pathSteps[cur.histIdx] = { node, matchIdx };
    return node;
  }

  /** @type {RiverActionStatus} */
  const u = { kind: "unacted" };
  const base = {
    player: /** @type {const} */ (0),
    lastRaiseSize: env.bigBlind,
    raises: 0,
    histIdx: 0,
  };
  /** @type {NodeCursor} */
  const initCursor =
    info.stacks0.length === 3
      ? {
          ...base,
          arity: 3,
          bets: [0, 0, 0],
          rems: info.stacks0,
          folded: [false, false, false],
          statuses: [u, u, u],
        }
      : {
          ...base,
          arity: 2,
          bets: [0, 0],
          rems: info.stacks0,
          folded: [false, false],
          statuses: [u, u],
        };
  return { root: buildNode(initCursor), targetNode, pathSteps };
}

/** @param {NLHEState} state @param {SubgameInfo} info @param {LegalAction[]} targetLegal @returns {{ root: DecisionNode, targetNode: DecisionNode }} */
export function buildRiverSubgameTree(state, info, targetLegal) {
  const { root, targetNode } = buildStreetTree(state, info, targetLegal);
  // The tree always holds the observed river actions, which lead to it.
  return { root, targetNode: /** @type {DecisionNode} */ (targetNode) };
}

/** @param {NLHEState} state @param {CompletedStreetInfo} info @returns {{ root: DecisionNode, pathSteps: PathStep[] }} */
export function buildCompletedStreetTree(state, info) {
  return buildStreetTree(state, info, []);
}
