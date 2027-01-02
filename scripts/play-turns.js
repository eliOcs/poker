import { createInterface } from "node:readline";
import {
  observedActionProb,
  runSubgameDcfr,
} from "../src/backend/deepcfr/river-search.js";
import { turnRiverPay115Options } from "../src/backend/deepcfr/turn-river-pay115.js";
import { buildTurnCombos } from "../src/backend/deepcfr/turn-search.js";

/**
 * The trainer starts this script to score the live turn search. It reads one
 * spot per line, and answers with how the search plays every hand at every
 * decision of the spot's betting tree.
 * @typedef {import("../src/backend/deepcfr/river-tree.js").DecisionNode} DecisionNode
 * @typedef {import("../src/backend/deepcfr/river-tree.js").RiverNode} RiverNode
 * @typedef {import("../src/backend/deepcfr/turn-search.js").FourCardBoard} FourCardBoard
 * @typedef {DecisionNode & { history: string }} NamedDecision
 * @typedef {{ board: FourCardBoard, hands: [number, number, number, number][], tree: RiverNode, iters: number }} Spot - each hand is two cards and how often each player holds them
 */

/** @param {number} a @param {number} b */
const handKey = (a, b) => `${Math.min(a, b)} ${Math.max(a, b)}`;

/** @param {RiverNode} node @param {number} count @returns {RiverNode} */
function withTables(node, count) {
  if (node.kind !== "decision") return node;
  const size = node.children.length * count;
  return /** @type {NamedDecision} */ ({
    ...node,
    children: node.children.map((child) => withTables(child, count)),
    regrets: new Float32Array(size),
    stratSum: new Float32Array(size),
    isTarget: false,
  });
}

/** @param {RiverNode} node @returns {NamedDecision[]} */
function decisionsOf(node) {
  if (node.kind !== "decision") return [];
  return [
    /** @type {NamedDecision} */ (node),
    ...node.children.flatMap(decisionsOf),
  ];
}

/** @param {Spot} spot */
function playTurn({ board, hands, tree, iters }) {
  const combos = buildTurnCombos(board, [board[0], board[1]]);
  const held = new Map(hands.map(([a, b, ...reach]) => [handKey(a, b), reach]));
  const pairs = combos.c0.map((a, i) => [a, combos.c1[i]]);
  const [r0, r1] = [0, 1].map((player) =>
    Float32Array.from(pairs, ([a, b]) => held.get(handKey(a, b))[player]),
  );
  const root = withTables(tree, combos.count);
  runSubgameDcfr(root, [r0, r1], combos.count, {
    ...turnRiverPay115Options(board, [r0, r1], combos),
    iters,
    warmup: Math.floor(iters / 4),
  });
  const decisions = decisionsOf(root).map((node) => ({
    history: node.history,
    player: node.player,
    probs: node.children.map((_, matchIdx) =>
      pairs.map((_hand, i) =>
        observedActionProb({ node, matchIdx }, combos.count, i),
      ),
    ),
  }));
  return { hands: pairs, decisions };
}

for await (const line of createInterface({ input: process.stdin })) {
  process.stdout.write(`${JSON.stringify(playTurn(JSON.parse(line)))}\n`);
}
