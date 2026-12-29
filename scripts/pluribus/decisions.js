/**
 * @typedef {{ type: "fold" } | { type: "call" } | { type: "raise", to: number }} Action
 * @typedef {{ id: number, button: number, stacks: number[], seat: number, hole: string[], board: string[], actions: Action[] }} DecisionRequest
 * @typedef {{ request: DecisionRequest, action: Action }} Decision
 */

const SEATS = 6;
const STACKS = "[10000, 10000, 10000, 10000, 10000, 10000]";
const BLINDS = "[50, 100, 0, 0, 0, 0]";

/** @param {string} text @param {string} key */
function readField(text, key) {
  const value = text.match(new RegExp(`^${key} = (.*)$`, "m"))?.[1];
  if (value === undefined) throw new Error(`hand has no ${key}`);
  return value;
}

/** @param {string} text @param {string} key */
function readStrings(text, key) {
  return [...readField(text, key).matchAll(/'([^']*)'/g)].map(([, s]) => s);
}

/** @param {string} cards */
function splitCards(cards) {
  return cards.match(/../g) ?? [];
}

/** @param {string} verb @param {string} amount @returns {Action} */
function parseAction(verb, amount) {
  if (verb === "f") return { type: "fold" };
  if (verb === "cc") return { type: "call" };
  if (verb === "cbr") return { type: "raise", to: Number(amount) };
  throw new Error(`unknown action: ${verb}`);
}

/**
 * Lists a player's decisions in a six-player hand of the Poker Hand History
 * format, as requests to the bot engine. The format numbers players from the
 * small blind, `p1`, to the button, `p6`, which gets seat 0.
 * @param {string} text
 * @param {string} playerName
 * @returns {Decision[]}
 */
export function decisionsOf(text, playerName) {
  if (
    readField(text, "starting_stacks") !== STACKS ||
    readField(text, "blinds_or_straddles") !== BLINDS
  ) {
    throw new Error("expected six players with 100 big blinds of 100");
  }
  const player = `p${readStrings(text, "players").indexOf(playerName) + 1}`;
  /** @type {string[]} */
  let hole = [];
  /** @type {string[]} */
  const board = [];
  /** @type {Action[]} */
  const actions = [];
  /** @type {Decision[]} */
  const decisions = [];

  for (const step of readStrings(text, "actions")) {
    const [actor, verb, first, second] = step.split(" ");
    if (verb === "dh" && first === player) hole = splitCards(second);
    if (verb === "db") board.push(...splitCards(first));
    if (actor === "d" || verb === "sm") continue;
    const action = parseAction(verb, first);
    if (actor === player) {
      const request = {
        id: 0,
        button: 0,
        stacks: Array(SEATS).fill(10000),
        seat: Number(player.slice(1)) % SEATS,
        hole,
        board: [...board],
        actions: [...actions],
      };
      decisions.push({ request, action });
    }
    actions.push(action);
  }
  return decisions;
}
