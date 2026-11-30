import { RIVER_COMBOS } from "./river-ranges.js";
import {
  NUM_SEATS,
  SEAT_INDICES,
  buildRaiseCandidates,
  canReopenAtBet,
  computeBetTransition,
  filterDistinctRaiseTargets,
  minRaiseToAmount,
  roundHalfEven,
  seatAtOffset,
  seatStack,
} from "./state.js";

/**
 * @typedef {import("../poker/types.js").Cents} Cents
 * @typedef {import("./state.js").ActionRecord} ActionRecord
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {0 | 1} RiverPlayer
 * @typedef {{ kind: "unacted" } | { kind: "acted", atBet: Cents }} RiverActionStatus
 * @typedef {{ kind: "fold" } | { kind: "call" } | { kind: "raise", to: Cents }} TreeAction
 * @typedef {{ kind: "fold", winner: RiverPlayer, oopContrib: number, ipContrib: number }} FoldNode
 * @typedef {{ kind: "showdown", contrib: number }} ShowdownNode
 * @typedef {{ kind: "decision", player: RiverPlayer, children: [RiverNode, ...RiverNode[]], regrets: Float32Array, stratSum: Float32Array, isTarget: boolean }} DecisionNode
 * @typedef {FoldNode | ShowdownNode | DecisionNode} RiverNode
 * @typedef {{ player: RiverPlayer, bet0: Cents, bet1: Cents, rem0: Cents, rem1: Cents, lastRaiseSize: Cents, raises: number, status0: RiverActionStatus, status1: RiverActionStatus, histIdx: number }} NodeCursor
 * @typedef {{ actingSeat: SeatIndex, oopSeat: SeatIndex, ipSeat: SeatIndex, pot0: Cents, oopStack0: Cents, ipStack0: Cents }} HeadsUpRiverInfo
 */

const MAX_OFF_PATH_RAISES = 2;
const MAX_ON_PATH_RAISES = 4;

/**
 * @template T
 * @param {readonly T[]} arr
 * @param {number} idx
 * @returns {T}
 */
function itemAt(arr, idx) {
  const val = arr[idx];
  if (val === undefined) {
    throw new RangeError(`Array index ${idx} out of bounds`);
  }
  return val;
}

/**
 * @param {NLHEState} state
 * @returns {SeatIndex}
 */
function requireFirstLiveAfterButton(state) {
  for (let off = 1; off <= NUM_SEATS; off += 1) {
    const candidate = seatAtOffset(state.button + off);
    if (state.seats[candidate].kind !== "folded") return candidate;
  }
  throw new Error("Expected a non-folded seat clockwise from button");
}

/**
 * @param {NLHEState} state
 * @returns {HeadsUpRiverInfo | undefined}
 */
export function identifyHeadsUpRiver(state) {
  if (state.street !== 3 || state.phase.kind !== "active") return undefined;
  const live = SEAT_INDICES.filter((s) => state.seats[s].kind !== "folded");
  if (live.length !== 2) return undefined;
  if (state.history.some((h) => h.street === 3 && h.action.kind === "fold")) {
    return undefined;
  }

  const oopSeat = requireFirstLiveAfterButton(state);
  const s0 = itemAt(live, 0);
  const ipSeat = s0 === oopSeat ? itemAt(live, 1) : s0;

  const oopPaid = state.streetBets[oopSeat];
  const ipPaid = state.streetBets[ipSeat];
  const pot0 = state.pot - oopPaid - ipPaid;
  const oopStack0 = seatStack(state.seats[oopSeat]) + oopPaid;
  const ipStack0 = seatStack(state.seats[ipSeat]) + ipPaid;
  if (pot0 <= 0 || oopStack0 <= 0 || ipStack0 <= 0) {
    throw new Error(
      `Invalid river-entry state (pot0=${pot0}, oopStack0=${oopStack0}, ipStack0=${ipStack0})`,
    );
  }
  return {
    actingSeat: state.phase.actingSeat,
    oopSeat,
    ipSeat,
    pot0,
    oopStack0,
    ipStack0,
  };
}

/**
 * @param {Cents} currentBet
 * @param {Cents} potAfterCall
 * @param {Cents} allInTo
 * @param {Cents} bigBlind
 * @param {number} raises
 * @param {boolean} offPath
 * @returns {Cents[]}
 */
function rawRaiseTargets(
  currentBet,
  potAfterCall,
  allInTo,
  bigBlind,
  raises,
  offPath,
) {
  if (!offPath) {
    return [
      ...buildRaiseCandidates(
        3,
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

/**
 * @param {TreeAction[]} actions
 * @param {ActionRecord} obs
 */
function ensureObservedRaise(actions, obs) {
  if (obs.action.kind !== "raise") return;
  const obsTo = obs.action.to;
  if (actions.some((a) => a.kind === "raise" && a.to === obsTo)) return;
  actions.push({ kind: "raise", to: obsTo });
  actions.sort((a, b) => {
    const d = actionOrderKey(a) - actionOrderKey(b);
    if (d !== 0) return d;
    return (a.kind === "raise" ? a.to : 0) - (b.kind === "raise" ? b.to : 0);
  });
}

/** @param {NodeCursor} cur */
function actingSeatMetrics(cur) {
  const isOop = cur.player === 0;
  return {
    myBet: isOop ? cur.bet0 : cur.bet1,
    myRem: isOop ? cur.rem0 : cur.rem1,
    oppRem: isOop ? cur.rem1 : cur.rem0,
    myStatus: isOop ? cur.status0 : cur.status1,
  };
}

/**
 * @param {LegalAction[]} targetLegal
 * @returns {TreeAction[]}
 */
function legalActionsToTree(targetLegal) {
  return targetLegal.map((la) =>
    la.kind === "fold"
      ? { kind: "fold" }
      : la.kind === "checkCall"
        ? { kind: "call" }
        : { kind: "raise", to: la.raiseTo },
  );
}

/**
 * @param {RiverActionStatus} status
 * @param {Cents} currentBet
 * @param {Cents} bigBlind
 */
function canStatusReopen(status, currentBet, bigBlind) {
  return canReopenAtBet(
    status.kind === "acted" ? status.atBet : undefined,
    currentBet,
    bigBlind,
  );
}

/**
 * @param {NodeCursor} cur
 * @param {Cents} currentBet
 * @param {Cents} potAfterCall
 * @param {Cents} bigBlind
 * @param {boolean} offPath
 * @param {TreeAction[]} actions
 */
function appendRaiseActions(
  cur,
  currentBet,
  potAfterCall,
  bigBlind,
  offPath,
  actions,
) {
  const { myBet, myRem, oppRem, myStatus } = actingSeatMetrics(cur);
  const toCall = Math.max(0, currentBet - myBet);
  const canReopen = canStatusReopen(myStatus, currentBet, bigBlind);
  const maxRaises = offPath ? MAX_OFF_PATH_RAISES : MAX_ON_PATH_RAISES;
  if (!canReopen || myRem <= toCall || oppRem <= 0 || cur.raises >= maxRaises) {
    return;
  }
  const sizes = buildRiverRaiseSizes(
    currentBet,
    cur.lastRaiseSize,
    potAfterCall,
    bigBlind,
    myBet,
    myRem,
    cur.raises,
    offPath,
  );
  for (const to of sizes) actions.push({ kind: "raise", to });
}

/**
 * @param {NodeCursor} cur
 * @param {Cents} pot0
 * @param {Cents} bigBlind
 * @param {ActionRecord[]} riverHist
 * @param {LegalAction[]} targetLegal
 * @returns {TreeAction[]}
 */
function actionsForNode(cur, pot0, bigBlind, riverHist, targetLegal) {
  if (cur.histIdx === riverHist.length) return legalActionsToTree(targetLegal);

  const currentBet = Math.max(cur.bet0, cur.bet1);
  const { myBet, myRem } = actingSeatMetrics(cur);
  const toCall = Math.max(0, currentBet - myBet);
  const potAfterCall = pot0 + cur.bet0 + cur.bet1 + Math.min(toCall, myRem);
  const offPath = cur.histIdx < 0;

  /** @type {TreeAction[]} */
  const actions = [];
  if (currentBet > myBet) actions.push({ kind: "fold" });
  actions.push({ kind: "call" });
  appendRaiseActions(cur, currentBet, potAfterCall, bigBlind, offPath, actions);
  if (!offPath) ensureObservedRaise(actions, itemAt(riverHist, cur.histIdx));
  return actions;
}

/**
 * @param {ActionRecord | undefined} obs
 * @param {TreeAction} act
 */
function matchesObservedAction(obs, act) {
  if (!obs) return false;
  if (obs.action.kind === "fold" && act.kind === "fold") return true;
  if (obs.action.kind === "call" && act.kind === "call") return true;
  return (
    obs.action.kind === "raise" &&
    act.kind === "raise" &&
    obs.action.to === act.to
  );
}

/**
 * @param {NodeCursor} cur
 * @param {{ kind: "call" } | { kind: "raise", to: Cents }} act
 * @param {number} nextHistIdx
 * @returns {NodeCursor}
 */
function advanceCursor(cur, act, nextHistIdx) {
  const isOop = cur.player === 0;
  const currentBet = Math.max(cur.bet0, cur.bet1);
  const { myBet, myRem } = actingSeatMetrics(cur);
  const tr = computeBetTransition(
    currentBet,
    myBet,
    myRem,
    cur.lastRaiseSize,
    cur.raises,
    act,
  );
  /** @type {RiverActionStatus} */
  const nextStatus = { kind: "acted", atBet: tr.newCurrentBet };

  if (isOop) {
    return {
      ...cur,
      player: 1,
      bet0: tr.newBet,
      rem0: tr.newRem,
      lastRaiseSize: tr.lastRaiseSize,
      raises: tr.raisesThisStreet,
      status0: nextStatus,
      histIdx: nextHistIdx,
    };
  }
  return {
    ...cur,
    player: 0,
    bet1: tr.newBet,
    rem1: tr.newRem,
    lastRaiseSize: tr.lastRaiseSize,
    raises: tr.raisesThisStreet,
    status1: nextStatus,
    histIdx: nextHistIdx,
  };
}

/** @param {NodeCursor} cur */
function nextPlayerMustAct(cur) {
  const { myBet, myRem, myStatus } = actingSeatMetrics(cur);
  return (
    myRem > 0 &&
    (myStatus.kind === "unacted" || myBet < Math.max(cur.bet0, cur.bet1))
  );
}

/**
 * @param {NLHEState} state
 * @param {Cents} pot0
 * @param {Cents} oopStack0
 * @param {Cents} ipStack0
 * @param {LegalAction[]} targetLegal
 * @returns {{ root: DecisionNode, targetNode: DecisionNode }}
 */
export function buildRiverSubgameTree(
  state,
  pot0,
  oopStack0,
  ipStack0,
  targetLegal,
) {
  const riverHist = state.history.filter((h) => h.street === 3);
  const bigBlind = state.bigBlind;
  /** @type {DecisionNode | undefined} */
  let targetNode;

  /**
   * @param {NodeCursor} cur
   * @returns {DecisionNode}
   */
  function buildNode(cur) {
    const isTarget = cur.histIdx === riverHist.length;
    const actions = actionsForNode(cur, pot0, bigBlind, riverHist, targetLegal);
    const obs =
      cur.histIdx >= 0 && cur.histIdx < riverHist.length
        ? itemAt(riverHist, cur.histIdx)
        : undefined;
    /** @type {RiverNode[]} */
    const children = [];

    for (const act of actions) {
      const nextHistIdx = matchesObservedAction(obs, act)
        ? cur.histIdx + 1
        : -1;
      if (act.kind === "fold") {
        children.push({
          kind: "fold",
          winner: cur.player === 0 ? 1 : 0,
          oopContrib: cur.bet0 / pot0,
          ipContrib: cur.bet1 / pot0,
        });
        continue;
      }
      const nextCur = advanceCursor(cur, act, nextHistIdx);
      children.push(
        nextPlayerMustAct(nextCur)
          ? buildNode(nextCur)
          : {
              kind: "showdown",
              contrib: Math.min(nextCur.bet0, nextCur.bet1) / pot0,
            },
      );
    }

    const [firstChild, ...restChildren] = children;
    if (!firstChild) {
      throw new Error("Decision node must have at least one legal action");
    }
    /** @type {[RiverNode, ...RiverNode[]]} */
    const nonEmptyChildren = [firstChild, ...restChildren];
    /** @type {DecisionNode} */
    const node = {
      kind: "decision",
      player: cur.player,
      children: nonEmptyChildren,
      regrets: new Float32Array(nonEmptyChildren.length * RIVER_COMBOS),
      stratSum: new Float32Array(nonEmptyChildren.length * RIVER_COMBOS),
      isTarget,
    };
    if (isTarget) targetNode = node;
    return node;
  }

  const root = buildNode({
    player: 0,
    bet0: 0,
    bet1: 0,
    rem0: oopStack0,
    rem1: ipStack0,
    lastRaiseSize: bigBlind,
    raises: 0,
    status0: { kind: "unacted" },
    status1: { kind: "unacted" },
    histIdx: 0,
  });
  if (!targetNode) {
    throw new Error("Failed to locate current river decision in subgame tree");
  }
  return { root, targetNode };
}
