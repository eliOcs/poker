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
  { id: 15, kind: "seat", seat: 1, name: "Alice", change: "sitOut" },
  { id: 16, kind: "blinds", level: 2, small: 25, big: 50, ante: 0 },
  { id: 17, kind: "hand", handNumber: 42 },
];

const chatTable = () =>
  gameView(
    createGame({
      seats: [
        createPlayer("You", { isCurrentPlayer: true }),
        createPlayer("Alice"),
        createPlayer(undefined),
        ...emptySeats(6),
      ],
    }),
    { tableLog: TABLE_LOG },
  );

export const CHAT_TEST_CASES = {
  // Open on desktop by default; the catalog opens it on mobile.
  "game-chat": chatTable,
  "game-chat-closed": chatTable,
};
