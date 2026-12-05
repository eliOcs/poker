import { describe, it } from "node:test";
import assert from "node:assert";
import { createGameBroadcaster } from "../../src/backend/game-broadcast.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";

function createWs() {
  return {
    readyState: 1,
    bufferedAmount: 0,
    sent: [],
    terminated: false,
    send(payload) {
      this.sent.push(JSON.parse(payload));
    },
    terminate() {
      this.terminated = true;
      this.readyState = 2;
    },
  };
}

describe("game broadcaster", () => {
  it("sends player move events to the moved tournament player only", () => {
    const movedPlayerTableSocket = createWs();
    const movedPlayerLobbySocket = createWs();
    const otherPlayerSocket = createWs();
    const clientConnections = new Map([
      [
        movedPlayerTableSocket,
        {
          user: { id: "p1", name: "Player 1" },
          gameId: "table1",
          tournamentId: "mtt1",
        },
      ],
      [
        movedPlayerLobbySocket,
        {
          user: { id: "p1", name: "Player 1" },
          gameId: null,
          tournamentId: "mtt1",
        },
      ],
      [
        otherPlayerSocket,
        {
          user: { id: "p2", name: "Player 2" },
          gameId: "table1",
          tournamentId: "mtt1",
        },
      ],
    ]);

    const broadcaster = createGameBroadcaster(new Map(), clientConnections, {
      getTournamentView: (tournamentId, playerId) => ({
        id: tournamentId,
        currentPlayer: {
          tableId: playerId === "p1" ? "table2" : "table1",
        },
        tables: [
          { tableId: "table1", tableName: "Table 1" },
          { tableId: "table2", tableName: "Table 2" },
        ],
      }),
    });

    broadcaster.broadcastTournamentStateMessage("mtt1", [
      {
        playerId: "p1",
        tournamentId: "mtt1",
        tableId: "table2",
        tableName: "Table 2",
      },
    ]);

    assert.deepEqual(
      movedPlayerTableSocket.sent.map((message) => message.type),
      ["playerMoved", "tournamentState"],
    );
    assert.deepEqual(movedPlayerTableSocket.sent[0], {
      type: "playerMoved",
      tournamentId: "mtt1",
      tableId: "table2",
      tableName: "Table 2",
    });
    assert.deepEqual(
      movedPlayerLobbySocket.sent.map((message) => message.type),
      ["playerMoved", "tournamentState"],
    );
    assert.deepEqual(
      otherPlayerSocket.sent.map((message) => message.type),
      ["tournamentState"],
    );
  });

  it("does not replay a player move to a socket that subscribes afterwards", () => {
    const closingLobbySocket = createWs();
    closingLobbySocket.readyState = 2;
    const clientConnections = new Map([
      [
        closingLobbySocket,
        {
          user: { id: "p1", name: "Player 1" },
          gameId: null,
          tournamentId: "mtt1",
        },
      ],
    ]);
    const broadcaster = createGameBroadcaster(new Map(), clientConnections, {
      getTournamentView: (tournamentId) => ({
        id: tournamentId,
        currentPlayer: { tableId: "table2" },
      }),
    });

    // The player is reseated while switching from the lobby socket to a table
    // socket, so no open socket receives the move.
    broadcaster.broadcastTournamentStateMessage("mtt1", [
      {
        playerId: "p1",
        tournamentId: "mtt1",
        tableId: "table2",
        tableName: "Table 2",
      },
    ]);
    const tableSocket = createWs();
    clientConnections.set(tableSocket, {
      user: { id: "p1", name: "Player 1" },
      gameId: "table1",
      tournamentId: "mtt1",
    });
    broadcaster.broadcastTournamentStateMessage("mtt1");

    assert.deepEqual(closingLobbySocket.sent, []);
    assert.deepEqual(
      tableSocket.sent.map((message) => message.type),
      ["tournamentState"],
    );
    assert.equal(
      tableSocket.sent[0].tournament.currentPlayer.tableId,
      "table2",
    );
  });

  it("does not count clients whose send queue has exceeded the limit", () => {
    const slowSocket = createWs();
    slowSocket.bufferedAmount = 256 * 1024;
    const clientConnections = new Map([
      [
        slowSocket,
        {
          user: { id: "p1", name: "Player 1" },
          gameId: "table1",
        },
      ],
    ]);
    const broadcaster = createGameBroadcaster(
      new Map(),
      /** @type {Map<import("ws").WebSocket, any>} */ (clientConnections),
      { getTournamentView: () => undefined },
    );

    const stats = broadcaster.broadcastGameMessage({
      type: "social",
      gameId: "table1",
      action: "emote",
      seat: 0,
      emoji: "👍",
    });

    assert.deepEqual(stats, { recipients: 0, maxPayloadBytes: 0 });
    assert.equal(slowSocket.terminated, true);
    assert.deepEqual(slowSocket.sent, []);
  });

  /**
   * @param {Record<string, { user: { id: string, name?: string }, gameId?: string, tournamentId?: string }>} connections - by socket name
   * @param {Partial<Parameters<typeof createGameBroadcaster>[2]>} [options]
   * @param {Map<string, import("../../src/backend/poker/game.js").Game>} [games]
   */
  function broadcasterFor(connections, options = {}, games = new Map()) {
    const sockets = Object.fromEntries(
      Object.keys(connections).map((name) => [name, createWs()]),
    );
    const clientConnections = new Map(
      Object.entries(connections).map(([name, conn]) => [sockets[name], conn]),
    );
    return {
      sockets,
      broadcaster: createGameBroadcaster(
        games,
        /** @type {Map<import("ws").WebSocket, any>} */ (clientConnections),
        { getTournamentView: () => undefined, ...options },
      ),
    };
  }

  it("sends each player at a table their own view of it", () => {
    const game = PokerGame.create({ kind: "cash" });
    game.seats[0] = Seat.occupied({ id: "p1" }, 1000);
    game.seats[1] = Seat.occupied({ id: "p2" }, 1000);
    const { sockets, broadcaster } = broadcasterFor(
      {
        alice: { user: { id: "p1" }, gameId: game.id },
        bob: { user: { id: "p2" }, gameId: game.id },
      },
      {},
      new Map([[game.id, game]]),
    );

    broadcaster.broadcastGameStateMessage(game.id);

    assert.deepEqual(
      [sockets.alice, sockets.bob].map((ws) => ws.sent[0].seats.length),
      [game.seats.length, game.seats.length],
    );
    assert.equal(
      broadcaster.broadcastGameMessage({
        type: "social",
        gameId: game.id,
        action: "emote",
        seat: 0,
        emoji: "👍",
      }).recipients,
      2,
    );
  });

  it("refuses to broadcast the state of a table that is gone", () => {
    const { broadcaster } = broadcasterFor({});

    assert.throws(
      () => broadcaster.broadcastGameStateMessage("gone"),
      /game gone not found/,
    );
  });

  it("tells a table that a hand was recorded", () => {
    const { sockets, broadcaster } = broadcasterFor({
      alice: { user: { id: "p1" }, gameId: "table1" },
    });

    broadcaster.broadcastGameMessage({
      type: "history",
      gameId: "table1",
      event: "handRecorded",
      handNumber: 3,
    });

    assert.deepEqual(sockets.alice.sent, [
      { type: "history", event: "handRecorded", handNumber: 3 },
    ]);
  });

  it("builds a lobby's state, and nothing for a missing tournament", () => {
    const { broadcaster } = broadcasterFor(
      {},
      {
        getTournamentView: (tournamentId) =>
          tournamentId === "mtt1" ? { id: "mtt1" } : undefined,
      },
    );
    const user = { id: "p1", settings: {} };

    assert.deepEqual(broadcaster.buildTournamentStateMessage("mtt1", user), {
      type: "tournamentState",
      tournament: { id: "mtt1" },
    });
    assert.equal(
      broadcaster.buildTournamentStateMessage("gone", user),
      undefined,
    );
  });

  it("refuses to broadcast the state of a tournament that is gone", () => {
    const { broadcaster } = broadcasterFor(
      { alice: { user: { id: "p1" }, tournamentId: "gone" } },
      { getTournamentView: () => undefined },
    );

    assert.throws(
      () => broadcaster.broadcastTournamentStateMessage("gone"),
      /tournament gone not found/,
    );
  });

  it("counts no tournament client whose send queue is full", () => {
    const { sockets, broadcaster } = broadcasterFor(
      {
        moved: { user: { id: "p1" }, tournamentId: "mtt1" },
        stayed: { user: { id: "p2" }, tournamentId: "mtt1" },
      },
      { getTournamentView: () => ({ id: "mtt1" }) },
    );
    sockets.moved.bufferedAmount = 256 * 1024;
    sockets.stayed.bufferedAmount = 256 * 1024;

    const stats = broadcaster.broadcastTournamentStateMessage("mtt1", [
      {
        playerId: "p1",
        tournamentId: "mtt1",
        tableId: "table2",
        tableName: "Table 2",
      },
    ]);

    assert.deepEqual(stats, { recipients: 0, maxPayloadBytes: 0 });
  });
});
