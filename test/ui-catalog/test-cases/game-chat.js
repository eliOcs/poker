import {
  createGame,
  createPlayer,
  emptySeats,
  gameView,
} from "./game-helpers.js";

const action = (id, seat, name, action, amount) => ({
  id,
  kind: "action",
  seat,
  name,
  action,
  ...(amount && { amount, allIn: false }),
});

const TABLE_LOG = [
  { id: 1, kind: "hand", handNumber: 41 },
  { id: 2, kind: "chat", seat: 1, name: "Alice", message: "Good luck all" },
  { id: 3, kind: "emote", seat: 0, name: "You", emoji: "😎" },
  {
    id: 4,
    kind: "chat",
    seat: 2,
    name: undefined,
    message:
      "A long message wraps across lines instead of widening the chat panel",
  },
  action(5, 2, undefined, "raise", 150),
  action(6, 0, "You", "call", 150),
  action(7, 1, "Alice", "fold"),
  { id: 8, kind: "board", street: "flop", cards: ["Jh", "Td", "5c"] },
  action(9, 2, undefined, "bet", 200),
  action(10, 0, "You", "fold"),
  {
    id: 11,
    kind: "win",
    seat: 2,
    name: undefined,
    amount: 525,
    hand: undefined,
  },
  { id: 12, kind: "show", seat: 2, name: undefined, cards: ["Ah", "Jc"] },
  { id: 13, kind: "chat", seat: 0, name: "You", message: "nh" },
  { id: 14, kind: "emote", seat: 1, name: "Alice", emoji: "😂" },
  { id: 15, kind: "voice", seat: 1, name: "Alice" },
  { id: 16, kind: "seat", seat: 1, name: "Alice", change: "sitOut" },
  { id: 17, kind: "blinds", level: 2, small: 25, big: 50, ante: 0 },
  { id: 18, kind: "hand", handNumber: 42 },
];

const FACING_BET = {
  game: { hand: { phase: "preflop", collectedPot: 0, currentBet: 100 } },
  you: {
    isActing: true,
    actions: [
      { action: "emote" },
      { action: "chat" },
      { action: "fold" },
      { action: "call", amount: 100 },
      { action: "raise", min: 200, max: 1000, step: 50 },
    ],
  },
  alice: { bet: 100 },
};

/** @param {{ game?: object, you?: object, alice?: object }} [turn] */
const chatTable = (turn = {}) =>
  gameView(
    createGame({
      ...turn.game,
      seats: [
        createPlayer("You", { isCurrentPlayer: true, ...turn.you }),
        createPlayer("Alice", turn.alice),
        createPlayer(undefined),
        ...emptySeats(6),
      ],
    }),
    { tableLog: TABLE_LOG },
  );

export const CHAT_TEST_CASES = {
  // Open on desktop by default; the catalog opens it on mobile.
  "game-chat": () => chatTable(),
  // Closed on the player's turn, the actions sit in the middle.
  "game-chat-closed": () => chatTable(FACING_BET),
  // Alice's voice clip plays: the catalog shows her seat talking.
  "game-chat-talking": () => chatTable(),
};
