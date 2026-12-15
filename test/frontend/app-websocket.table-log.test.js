import { expect } from "@open-wc/testing";
import { MockWebSocket } from "./fixtures/index.js";
import { createApp } from "./fixtures/app-websocket.js";
import { connectToGame } from "../../src/frontend/app-websocket.js";
import { TABLE_LOG_LIMIT } from "../../src/shared/table-log.js";

describe("app-websocket table log", () => {
  const OriginalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    MockWebSocket.instances = [];
    globalThis.WebSocket = MockWebSocket;
  });

  afterEach(() => {
    globalThis.WebSocket = OriginalWebSocket;
  });

  it("keeps the latest entries a table sends, and none of another table's", () => {
    const app = createApp();
    connectToGame(app, app.path);
    const socket = MockWebSocket.instances.at(-1);
    const entry = (id) => ({ id, kind: "emote", seat: 0, emoji: "👍" });
    const ids = () => app.tableLog.map(({ id }) => id);

    socket.simulateMessage({ type: "tableLog", entries: [entry(1)] });
    socket.simulateMessage({
      type: "tableLogEntries",
      entries: Array.from({ length: TABLE_LOG_LIMIT }, (_, i) => entry(i + 2)),
    });
    expect([ids()[0], ids().at(-1), ids().length]).to.deep.equal([
      2,
      TABLE_LOG_LIMIT + 1,
      TABLE_LOG_LIMIT,
    ]);

    socket.simulateMessage({ type: "tableLog", entries: [entry(7)] });
    expect(ids()).to.deep.equal([7]);

    connectToGame(app, "/cash/othergame");
    expect(app.tableLog).to.deep.equal([]);
  });
});
