import { expect, waitUntil } from "@open-wc/testing";
import { MockWebSocket } from "./fixtures/index.js";
import { createApp } from "./fixtures/app-websocket.js";
import { connectToGame, sendToGame } from "../../src/frontend/app-websocket.js";

describe("app-websocket voice", () => {
  const { WebSocket, AudioContext } = window;
  const node = { connect() {}, gain: { setValueAtTime() {} } };
  /** The audio module keeps the first context it makes, so all tests share one. */
  const context = {
    state: "running",
    currentTime: 0,
    decoded: [],
    createBufferSource: () => ({ ...node, start() {} }),
    createGain: () => node,
    decodeAudioData: async (clip) => {
      context.decoded.push([...new Uint8Array(clip)]);
      return { duration: 2 };
    },
  };
  let socket;
  let app;

  beforeEach(() => {
    window.WebSocket = MockWebSocket;
    window.AudioContext = function () {
      return context;
    };
    // Past any clip an earlier test left playing.
    context.currentTime += 100;
    Object.assign(context, { state: "running", decoded: [] });
    app = createApp();
    connectToGame(app, app.path);
    socket = MockWebSocket.instances.at(-1);
  });

  afterEach(() => {
    Object.assign(window, { WebSocket, AudioContext });
  });

  it("sends a voice clip as bytes, and plays one after the seat it starts with", async () => {
    sendToGame(app, Uint8Array.of(1, 2).buffer);
    socket.simulateBinaryMessage(Uint8Array.of(4, 10, 20));
    await waitUntil(() => context.decoded.length);

    expect(socket.sent.map((clip) => [...new Uint8Array(clip)])).to.deep.equal([
      [1, 2],
    ]);
    expect([socket.binaryType, context.decoded]).to.deep.equal([
      "arraybuffer",
      [[10, 20]],
    ]);
  });

  it("shows who talks for as long as their clip plays, if it plays", async () => {
    context.state = "suspended";
    socket.simulateBinaryMessage(Uint8Array.of(4, 10));
    await new Promise((resolve) => setTimeout(resolve));
    expect(app.socialAction, "silent while sound is off").to.equal(undefined);

    context.state = "running";
    socket.simulateBinaryMessage(Uint8Array.of(4, 10));
    await waitUntil(() => app.socialAction);
    expect(app.socialAction).to.deep.equal({
      type: "social",
      action: "voice",
      seat: 4,
      delay: 0,
      duration: 2,
    });
  });
});
