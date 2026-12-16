import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { createGameBroadcaster } from "../../src/backend/game-broadcast.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import * as TableLog from "../../src/backend/poker/table-log.js";
import { FIRST_SEAT, seatIndex } from "../../src/backend/poker/seat-index.js";
import { createMttContext, createUser } from "./mtt-test-context.js";

/** @typedef {import("ws").WebSocket & { sent: unknown[], terminated: boolean }} SocketStub */

/** @returns {SocketStub} */
function createWs() {
  return /** @type {SocketStub} */ (
    /** @type {unknown} */ ({
      readyState: 1,
      bufferedAmount: 0,
      sent: [],
      terminated: false,
      /** @param {string | Uint8Array} payload - bytes are a binary frame */
      send(payload) {
        this.sent.push(
          typeof payload === "string" ? JSON.parse(payload) : payload,
        );
      },
      terminate() {
        this.terminated = true;
        this.readyState = 2;
      },
    })
  );
}

const SEND_QUEUE_LIMIT = 256 * 1024;

/** @param {unknown} message */
function isTableLogMessage(message) {
  return (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    (message.type === "tableLog" || message.type === "tableLogEntries")
  );
}

/**
 * @param {unknown} view - a table view a player was sent
 * @returns {number}
 */
function ownSeatIndex(view) {
  assert.ok(view && typeof view === "object" && "seats" in view);
  assert.ok(Array.isArray(view.seats));
  return view.seats.findIndex(
    (/** @type {unknown} */ seat) =>
      typeof seat === "object" &&
      seat !== null &&
      "isCurrentPlayer" in seat &&
      seat.isCurrentPlayer === true,
  );
}

/**
 * @param {Record<string, { userId: string, gameId?: string, tournamentId?: string }>} connections - by socket name
 * @param {Parameters<typeof createGameBroadcaster>[2]} tournaments
 * @param {Map<string, import("../../src/backend/poker/game.js").Game>} [games]
 */
function broadcasterFor(connections, tournaments, games = new Map()) {
  const sockets = Object.fromEntries(
    Object.keys(connections).map((name) => [name, createWs()]),
  );
  const clientConnections = new Map(
    Object.entries(connections).map(([name, { userId, ...conn }]) => [
      /** @type {SocketStub} */ (sockets[name]),
      { user: createUser(userId), ...conn },
    ]),
  );
  return {
    sockets,
    clientConnections,
    broadcaster: createGameBroadcaster(games, clientConnections, tournaments),
  };
}

const NO_TOURNAMENTS = {
  /** @returns {object} */
  getTournamentView: () => {
    throw new Error("no tournament is broadcast");
  },
  findTournamentView: () => undefined,
};

describe("game broadcaster", () => {
  it("does not count clients whose send queue has exceeded the limit", () => {
    const { sockets, broadcaster } = broadcasterFor(
      { slow: { userId: "p1", gameId: "table1" } },
      NO_TOURNAMENTS,
    );
    const slow = /** @type {SocketStub} */ (sockets.slow);
    slow.bufferedAmount = SEND_QUEUE_LIMIT;

    const stats = broadcaster.broadcastGameMessage({
      type: "social",
      gameId: "table1",
      action: "emote",
      seat: 0,
      emoji: "👍",
    });

    assert.deepEqual(stats, { recipients: 0, maxPayloadBytes: 0 });
    assert.equal(slow.terminated, true);
    assert.deepEqual(slow.sent, []);
  });

  it("sends each player at a table their own view of it", () => {
    const game = PokerGame.create({ kind: "cash" });
    game.seats[0] = Seat.occupied({ id: "p1" }, 1000);
    game.seats[1] = Seat.occupied({ id: "p2" }, 1000);
    const { sockets, broadcaster } = broadcasterFor(
      {
        alice: { userId: "p1", gameId: game.id },
        bob: { userId: "p2", gameId: game.id },
      },
      NO_TOURNAMENTS,
      new Map([[game.id, game]]),
    );

    broadcaster.broadcastGameStateMessage(game.id);

    assert.deepEqual(
      [sockets.alice, sockets.bob].map((ws) => ownSeatIndex(ws?.sent[0])),
      [0, 1],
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

  it("sends everyone at a table its whole log once, then only what is added", () => {
    const game = PokerGame.create({ kind: "cash" });
    game.seats[0] = Seat.occupied({ id: "p1", name: "Alice" }, 1000);
    /** @param {string} message */
    const chat = (message) =>
      TableLog.append(game.tableLog, {
        kind: "chat",
        seat: FIRST_SEAT,
        name: "Alice",
        message,
      });
    const { sockets, broadcaster } = broadcasterFor(
      {
        player: { userId: "p1", gameId: game.id },
        spectator: { userId: "p2", gameId: game.id },
      },
      NO_TOURNAMENTS,
      new Map([[game.id, game]]),
    );

    chat("hi");
    broadcaster.broadcastGameStateMessage(game.id);
    const [hi] = game.tableLog;
    chat("gl");
    broadcaster.broadcastGameStateMessage(game.id);
    const gl = game.tableLog.at(-1);
    broadcaster.broadcastGameStateMessage(game.id);

    for (const socket of [sockets.player, sockets.spectator]) {
      assert.deepEqual(
        socket?.sent.filter((message) => isTableLogMessage(message)),
        [
          { type: "tableLog", entries: [hi] },
          { type: "tableLogEntries", entries: [gl] },
        ],
      );
    }
  });

  it("plays a voice clip to the table but its speaker, who still gets the log", () => {
    const game = PokerGame.create({ kind: "cash" });
    game.seats[2] = Seat.occupied({ id: "p1", name: "Alice" }, 1000);
    const { sockets, broadcaster } = broadcasterFor(
      {
        speaker: { userId: "p1", gameId: game.id },
        listener: { userId: "p2", gameId: game.id },
      },
      NO_TOURNAMENTS,
      new Map([[game.id, game]]),
    );

    const stats = broadcaster.broadcastGameMessage({
      type: "voice",
      gameId: game.id,
      seat: seatIndex(2),
      speakerId: "p1",
      clip: Buffer.from([7, 8]),
    });

    const logged = { type: "tableLog", entries: [] };
    assert.equal(stats.recipients, 1);
    assert.deepEqual(
      [sockets.speaker?.sent, sockets.listener?.sent],
      [[logged], [Buffer.from([2, 7, 8]), logged]],
    );
  });

  it("refuses to broadcast the state of a table that is gone", () => {
    const { broadcaster } = broadcasterFor({}, NO_TOURNAMENTS);

    assert.throws(
      () => broadcaster.broadcastGameStateMessage("gone"),
      /game gone not found/,
    );
  });

  it("tells a table that a hand was recorded", () => {
    const { sockets, broadcaster } = broadcasterFor(
      { alice: { userId: "p1", gameId: "table1" } },
      NO_TOURNAMENTS,
    );

    broadcaster.broadcastGameMessage({
      type: "history",
      gameId: "table1",
      event: "handRecorded",
      handNumber: 3,
    });

    assert.deepEqual(sockets.alice?.sent, [
      { type: "history", event: "handRecorded", handNumber: 3 },
    ]);
  });

  describe("for a running tournament", () => {
    const ctx = createMttContext();
    /** @type {string} */
    let tournamentId;
    /** @type {string} */
    let tableId;

    beforeEach(() => {
      ctx.setup();
      tournamentId = ctx.manager.createTournament({
        owner: createUser("p1"),
        buyIn: 500,
        tableSize: 6,
      });
      ctx.manager.registerPlayer(tournamentId, createUser("p2"));
      ctx.manager.startTournament(tournamentId, "p1");
      tableId = /** @type {string} */ (
        ctx.manager.getTournamentView(tournamentId, "p1").currentPlayer.tableId
      );
    });

    afterEach(() => ctx.teardown());

    /** @param {Parameters<typeof broadcasterFor>[0]} connections */
    function tournamentBroadcaster(connections) {
      return broadcasterFor(
        connections,
        {
          getTournamentView: ctx.manager.getTournamentView,
          findTournamentView: ctx.manager.findTournamentView,
        },
        ctx.games,
      );
    }

    /** @param {string} playerId */
    function lobbyState(playerId) {
      return JSON.parse(
        JSON.stringify({
          type: "tournamentState",
          tournament: ctx.manager.getTournamentView(tournamentId, playerId),
        }),
      );
    }

    function moveOfP1() {
      return {
        playerId: "p1",
        tournamentId,
        tableId,
        tableName: "Table 1",
      };
    }

    it("sends player move events to the moved tournament player only", () => {
      const { sockets, broadcaster } = tournamentBroadcaster({
        movedTable: { userId: "p1", gameId: tableId, tournamentId },
        movedLobby: { userId: "p1", tournamentId },
        other: { userId: "p2", gameId: tableId, tournamentId },
      });

      broadcaster.broadcastTournamentStateMessage(tournamentId, [moveOfP1()]);

      const moved = {
        type: "playerMoved",
        tournamentId,
        tableId,
        tableName: "Table 1",
      };
      assert.deepEqual(sockets.movedTable?.sent, [moved, lobbyState("p1")]);
      assert.deepEqual(sockets.movedLobby?.sent, [moved, lobbyState("p1")]);
      assert.deepEqual(sockets.other?.sent, [lobbyState("p2")]);
    });

    it("does not replay a player move to a socket that subscribes afterwards", () => {
      const { sockets, clientConnections, broadcaster } = tournamentBroadcaster(
        { closingLobby: { userId: "p1", tournamentId } },
      );
      const closingLobby = /** @type {SocketStub} */ (sockets.closingLobby);
      closingLobby.readyState = 2;

      broadcaster.broadcastTournamentStateMessage(tournamentId, [moveOfP1()]);
      const tableSocket = createWs();
      clientConnections.set(tableSocket, {
        user: createUser("p1"),
        gameId: tableId,
        tournamentId,
      });
      broadcaster.broadcastTournamentStateMessage(tournamentId);

      assert.deepEqual(closingLobby.sent, []);
      assert.deepEqual(tableSocket.sent, [lobbyState("p1")]);
    });

    it("builds a lobby's state, and nothing for a missing tournament", () => {
      const { broadcaster } = tournamentBroadcaster({});

      assert.deepEqual(
        JSON.parse(
          JSON.stringify(
            broadcaster.buildTournamentStateMessage(
              tournamentId,
              createUser("p1"),
            ),
          ),
        ),
        lobbyState("p1"),
      );
      assert.equal(
        broadcaster.buildTournamentStateMessage("gone", createUser("p1")),
        undefined,
      );
    });

    it("counts no tournament client whose send queue is full", () => {
      const { sockets, broadcaster } = tournamentBroadcaster({
        moved: { userId: "p1", tournamentId },
        stayed: { userId: "p2", tournamentId },
      });
      for (const socket of Object.values(sockets)) {
        socket.bufferedAmount = SEND_QUEUE_LIMIT;
      }

      const stats = broadcaster.broadcastTournamentStateMessage(tournamentId, [
        moveOfP1(),
      ]);

      assert.deepEqual(stats, { recipients: 0, maxPayloadBytes: 0 });
    });
  });
});
