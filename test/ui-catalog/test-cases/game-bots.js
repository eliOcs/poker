/** A learner's private table against bots: bot badges, BB amounts, no blinds. */
import { renderGameView } from "/src/frontend/app-render.js";
import { createGame, createPlayer } from "./game-helpers.js";

/** @param {string} name */
function bot(name, overrides = {}) {
  const seat = createPlayer(name, { stack: 10000, cards: ["??", "??"] });
  seat.player = { ...seat.player, bot: true };
  return Object.assign(seat, overrides);
}

/**
 * @param {string} playerName
 * @param {number} seatIndex
 * @param {number} netWinnings
 * @param {number} winRate
 */
function ranking(playerName, seatIndex, netWinnings, winRate) {
  return {
    seatIndex,
    playerId: playerName.toLowerCase(),
    playerName,
    stack: 10000,
    totalBuyIn: 10000 - netWinnings,
    netWinnings,
    handsPlayed: 124,
    winRate,
  };
}

/** @param {object} game */
function botTableView(game) {
  return renderGameView(
    {
      game,
      gameConnectionStatus: "connected",
      socialAction: undefined,
      tableLog: [],
      user: undefined,
    },
    { kind: "bots", tableId: "test123" },
  );
}

/**
 * @param {string} cards - Dealt "As", needed "Js!", rank "A?", suit "?s", any "?"
 */
function example(cards) {
  return cards.split(" ").map((card) => {
    if (card === "?") return { kind: "any" };
    if (card.endsWith("!")) return { kind: "needed", card: card.slice(0, -1) };
    if (card.endsWith("?")) return { kind: "rank", rank: card[0] };
    if (card.startsWith("?")) return { kind: "suit", suit: card[1] };
    return { kind: "dealt", card };
  });
}

/** The odds the server sends for A♠K♠ on Q♠ 7♦ 2♠. */
const FLUSH_DRAW_ODDS = {
  "royal flush": {
    probability: 0.0009,
    example: example("As Ks Qs Js! Ts!"),
  },
  flush: { probability: 0.3488, example: example("As Ks Qs 2s ?s") },
  straight: { probability: 0.0083, example: example("As Ks Qs J? T?") },
  "3 of a kind": { probability: 0.012, example: example("As A? A? Ks Qs") },
  "2 pair": { probability: 0.0722, example: example("As A? Ks K? Qs") },
  pair: { probability: 0.333, example: example("As A? Ks Qs 7d") },
  "high card": { probability: 0.2248, example: example("As Ks Qs 7d ?") },
};

/** @param {object} [chipOverrides] */
function flopFacingBetTable(chipOverrides = {}) {
  return botTableView(
    createGame({
      button: 3,
      blinds: { ante: 0, small: 50, big: 100 },
      board: { cards: ["Qs", "7d", "2s"] },
      hand: {
        phase: "flop",
        pots: [650],
        currentBet: 450,
        actingSeat: 0,
      },
      seats: [
        createPlayer("You", {
          isCurrentPlayer: true,
          isActing: true,
          stack: 9700,
          cards: ["As", "Ks"],
          actions: [
            { action: "fold" },
            { action: "call", amount: 450 },
            { action: "raise", min: 900, max: 9700, step: 50 },
          ],
          handRank: "A High",
          handName: "high card",
          riverOdds: FLUSH_DRAW_ODDS,
          potOdds: { call: 450, pot: 1100 },
        }),
        bot("Ada", { folded: true, cards: [], lastAction: "fold" }),
        bot("Chip", {
          stack: 9250,
          bet: 450,
          lastAction: "bet",
          ...chipOverrides,
        }),
        bot("Pixel", { folded: true, cards: [], lastAction: "fold" }),
        bot("Turing", { folded: true, cards: [], lastAction: "fold" }),
        bot("Volt", { folded: true, cards: [], lastAction: "fold" }),
      ],
    }),
  );
}

export const BOT_TABLE_TEST_CASES = {
  // Facing a bet, so the price of calling follows the hands.
  "game-bots-hand-rankings-modal": () => flopFacingBetTable(),

  "game-bots-opponent-range-modal": () =>
    flopFacingBetTable({ canInspectRange: true }),

  // Stacks reset to 100 BB, so the rankings carry the session's result in BB.
  "game-bots-rankings-modal": () =>
    botTableView(
      createGame({
        blinds: { ante: 0, small: 50, big: 100 },
        seats: [
          createPlayer("You", { isCurrentPlayer: true, stack: 10000 }),
          bot("Ada"),
          bot("Chip"),
          bot("Pixel"),
          bot("Turing"),
          bot("Volt"),
        ],
        rankings: [
          ranking("Chip", 2, 4275, 34.48),
          ranking("You", 0, 1550, 12.5),
          ranking("Volt", 5, 25, 0.2),
          ranking("Ada", 1, -650, -5.24),
          ranking("Turing", 4, -1850, -14.92),
          ranking("Pixel", 3, -3350, -27.02),
        ],
      }),
    ),

  "game-bots-table": () =>
    botTableView(
      createGame({
        button: 3,
        blinds: { ante: 0, small: 50, big: 100 },
        hand: {
          phase: "preflop",
          pots: [],
          currentBet: 300,
          actingSeat: 0,
        },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            isActing: true,
            stack: 10000,
            cards: ["Qh", "Qd"],
            actions: [
              { action: "fold" },
              { action: "call", amount: 300 },
              { action: "raise", min: 500, max: 10000, step: 50 },
            ],
            handRank: "Pair of Queens",
          }),
          bot("Ada", { folded: true, cards: [], lastAction: "fold" }),
          bot("Chip", { stack: 9700, bet: 300, lastAction: "raise" }),
          bot("Pixel", { folded: true, cards: [], lastAction: "fold" }),
          bot("Turing", { stack: 9950, bet: 50 }),
          bot("Volt", { stack: 9900, bet: 100 }),
        ],
      }),
    ),

  "game-bots-waiting": () =>
    botTableView(
      createGame({
        button: 3,
        blinds: { ante: 0, small: 50, big: 100 },
        board: { cards: ["Qs", "7d", "2c"] },
        hand: {
          phase: "flop",
          pots: [650],
          currentBet: 0,
          actingSeat: 2,
        },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 9700,
            cards: ["Qh", "Qd"],
            lastAction: "check",
            actions: [{ action: "preAction", callAmount: 0 }],
            handRank: "Three of a Kind, Queens",
          }),
          bot("Ada", { folded: true, cards: [], lastAction: "fold" }),
          bot("Chip", { stack: 9700, isActing: true }),
          bot("Pixel", { folded: true, cards: [], lastAction: "fold" }),
          bot("Turing", { folded: true, cards: [], lastAction: "fold" }),
          bot("Volt", { folded: true, cards: [], lastAction: "fold" }),
        ],
      }),
    ),

  "game-bots-feedback-waiting": () =>
    botTableView(
      createGame({
        button: 3,
        blinds: { ante: 0, small: 50, big: 100 },
        board: { cards: ["Qs", "7d", "2c"] },
        hand: {
          phase: "flop",
          pots: [650],
          currentBet: 0,
          actingSeat: 2,
        },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 9700,
            cards: ["Qh", "Qd"],
            lastAction: "check",
            actions: [{ action: "preAction", callAmount: 0 }],
            handRank: "Three of a Kind, Queens",
            decisionFeedback: {
              grade: "optimal",
              strategy: [
                { action: "check", frequency: 0.62 },
                { action: "bet", to: 220, frequency: 0.31 },
                { action: "bet", to: 490, frequency: 0.07 },
              ],
              chosen: 0,
            },
          }),
          bot("Ada", { folded: true, cards: [], lastAction: "fold" }),
          bot("Chip", { stack: 9700, isActing: true }),
          bot("Pixel", { folded: true, cards: [], lastAction: "fold" }),
          bot("Turing", { folded: true, cards: [], lastAction: "fold" }),
          bot("Volt", { folded: true, cards: [], lastAction: "fold" }),
        ],
      }),
    ),

  "game-bots-feedback-folded": () =>
    botTableView(
      createGame({
        button: 3,
        blinds: { ante: 0, small: 50, big: 100 },
        board: { cards: ["Qs", "7d", "2c"] },
        hand: {
          phase: "flop",
          pots: [870],
          currentBet: 220,
          actingSeat: 1,
        },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 9700,
            folded: true,
            cards: [],
            lastAction: "fold",
            actions: [],
            decisionFeedback: {
              grade: "suboptimal",
              strategy: [
                { action: "fold", frequency: 0.02 },
                { action: "call", frequency: 0.61 },
                { action: "raise", to: 750, frequency: 0.2 },
                { action: "raise", to: 1500, frequency: 0.12 },
                { action: "raise", to: 9920, frequency: 0.05 },
              ],
              chosen: 0,
            },
          }),
          bot("Ada", { stack: 9700, isActing: true }),
          bot("Chip", { stack: 9480, bet: 220, lastAction: "bet" }),
          bot("Pixel", { folded: true, cards: [], lastAction: "fold" }),
          bot("Turing", { folded: true, cards: [], lastAction: "fold" }),
          bot("Volt", { folded: true, cards: [], lastAction: "fold" }),
        ],
      }),
    ),

  "game-bots-waiting-for-turn": () =>
    botTableView(
      createGame({
        button: 3,
        blinds: { ante: 0, small: 50, big: 100 },
        board: { cards: ["Qs", "7d", "2c"] },
        hand: {
          phase: "flop",
          pots: [650],
          currentBet: 0,
          actingSeat: 2,
        },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 9700,
            folded: true,
            cards: [],
            lastAction: "fold",
            actions: [],
          }),
          bot("Ada", { stack: 9700, lastAction: "check" }),
          bot("Chip", { stack: 9700, isActing: true }),
          bot("Pixel", { folded: true, cards: [], lastAction: "fold" }),
          bot("Turing", { folded: true, cards: [], lastAction: "fold" }),
          bot("Volt", { folded: true, cards: [], lastAction: "fold" }),
        ],
      }),
    ),
};
