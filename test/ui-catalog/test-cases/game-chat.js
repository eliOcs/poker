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
  action(2, 2, undefined, "raise", 150),
  action(3, 0, "You", "call", 150),
  action(4, 1, "Alice", "fold"),
  { id: 5, kind: "chat", seat: 1, name: "Alice", message: "Good luck all" },
  { id: 6, kind: "emote", seat: 0, name: "You", emoji: "😎" },
  { id: 7, kind: "hand", handNumber: 42 },
  {
    id: 8,
    kind: "chat",
    seat: 2,
    name: undefined,
    message:
      "A long message wraps across lines instead of widening the chat panel",
  },
  { id: 9, kind: "chat", seat: 0, name: "You", message: "gl" },
  action(10, 0, "You", "check"),
  { id: 11, kind: "emote", seat: 1, name: "Alice", emoji: "😂" },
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
