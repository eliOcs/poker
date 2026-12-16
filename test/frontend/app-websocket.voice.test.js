import { expect } from "@open-wc/testing";
import { MockWebSocket } from "./fixtures/index.js";
import { createApp } from "./fixtures/app-websocket.js";
import { connectToGame, sendToGame } from "../../src/frontend/app-websocket.js";

describe("app-websocket voice", () => {
  const { WebSocket, AudioContext } = window;

  afterEach(() => {
    Object.assign(window, { WebSocket, AudioContext });
  });

  it("sends a voice clip as bytes, and plays one after the seat it starts with", () => {
    const decoded = [];
    window.WebSocket = MockWebSocket;
    window.AudioContext = class {
      state = "running";
      createBufferSource = () => ({});
      decodeAudioData = (clip) => {
        decoded.push([...new Uint8Array(clip)]);
        return new Promise(() => {});
      };
    };
    const app = createApp();
    connectToGame(app, app.path);
    const socket = MockWebSocket.instances.at(-1);

    sendToGame(app, Uint8Array.of(1, 2).buffer);
    socket.simulateBinaryMessage(Uint8Array.of(4, 10, 20));

    expect(socket.sent.map((clip) => [...new Uint8Array(clip)])).to.deep.equal([
      [1, 2],
    ]);
    expect([socket.binaryType, decoded]).to.deep.equal([
      "arraybuffer",
      [[10, 20]],
    ]);
  });
});
