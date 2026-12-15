import {
  createGame,
  createPlayer,
  emptySeats,
  gameView,
} from "./game-helpers.js";

const TABLE_LOG = [
  { id: 1, kind: "chat", seat: 1, name: "Alice", message: "Good luck all" },
  { id: 2, kind: "emote", seat: 0, name: "You", emoji: "😎" },
  {
    id: 3,
    kind: "chat",
    seat: 2,
    name: undefined,
    message:
      "A long message wraps across lines instead of widening the chat panel",
  },
  { id: 4, kind: "chat", seat: 0, name: "You", message: "gl" },
  { id: 5, kind: "emote", seat: 1, name: "Alice", emoji: "😂" },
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
