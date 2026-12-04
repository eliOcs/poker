import { describe, it } from "node:test";
import assert from "node:assert";
import * as Seat from "../../src/backend/poker/seat.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import {
  handlePlayerDisconnected,
  markPlayerConnected,
  markTournamentPlayerConnected,
  sendInitialTournamentMessage,
} from "../../src/backend/ws-connection.js";
import { createTestGame, seatView } from "./poker/test-helpers.js";

describe("ws-connection", () => {
  it("refreshes player identity when a recovered seat reconnects", () => {
    const game = createTestGame({ seats: 2 });
    game.id = "table-1";
    game.seats[0] = Seat.occupied({ id: "player-1", name: "Old name" }, 1000);
    game.seats[0].disconnected = true;
    const broadcasts = [];

    markPlayerConnected(
      game,
      { id: "player-1", name: "New name", avatarRevision: "revision-1" },
      game.id,
      (gameId) => broadcasts.push(gameId),
    );

    assert.equal(seatView(game, 0).player.name, "New name");
    assert.equal(seatView(game, 0).player.avatarRevision, "revision-1");
    assert.equal(seatView(game, 0).disconnected, false);
    assert.deepEqual(broadcasts, [game.id]);
  });

  it("marks a seat disconnected when the last socket closes", () => {
    const game = createTestGame({ seats: 2 });
    game.id = "table-1";
    game.seats[0] = Seat.occupied({ id: "player-1", name: "Player 1" }, 1000);

    const games = new Map([[game.id, game]]);
    const clientConnections = new Map();
    const conn = {
      gameId: game.id,
      user: { id: "player-1", name: "Player 1" },
    };
    const broadcastedGameIds = [];

    handlePlayerDisconnected(
      conn,
      games,
      clientConnections,
      () => {},
      (gameId) => broadcastedGameIds.push(gameId),
    );

    assert.equal(seatView(game, 0).empty, false);
    assert.equal(seatView(game, 0).disconnected, true);
    assert.deepEqual(broadcastedGameIds, [game.id]);
  });

  it("keeps a seat connected when another socket for that player is still open", () => {
    const game = createTestGame({ seats: 2 });
    game.id = "table-1";
    game.seats[0] = Seat.occupied({ id: "player-1", name: "Player 1" }, 1000);

    const games = new Map([[game.id, game]]);
    const otherSocket = /** @type {import("ws").WebSocket} */ ({
      readyState: 1,
    });
    const clientConnections = new Map([
      [
        otherSocket,
        {
          gameId: game.id,
          user: { id: "player-1", name: "Player 1" },
        },
      ],
    ]);
    const conn = {
      gameId: game.id,
      user: { id: "player-1", name: "Player 1" },
    };
    let broadcastCount = 0;

    handlePlayerDisconnected(
      conn,
      games,
      clientConnections,
      () => {},
      () => {
        broadcastCount += 1;
      },
    );

    assert.equal(seatView(game, 0).empty, false);
    assert.equal(seatView(game, 0).disconnected, false);
    assert.equal(broadcastCount, 0);
  });

  it("keeps an MTT seat connected while the player has a lobby socket open", () => {
    const game = PokerGame.createMttTable({
      tournamentId: "mtt-1",
      tableName: "Table 1",
      startTime: "2026-05-22T20:00:00.000Z",
    });
    game.id = "table-1";
    game.seats[0] = Seat.occupied({ id: "player-1", name: "Player 1" }, 1000);

    const games = new Map([[game.id, game]]);
    const lobbySocket = /** @type {import("ws").WebSocket} */ ({
      readyState: 1,
    });
    const clientConnections = new Map([
      [
        lobbySocket,
        {
          gameId: null,
          tournamentId: "mtt-1",
          user: { id: "player-1", name: "Player 1" },
        },
      ],
    ]);
    const conn = {
      gameId: game.id,
      tournamentId: "mtt-1",
      user: { id: "player-1", name: "Player 1" },
    };
    let broadcastCount = 0;

    handlePlayerDisconnected(
      conn,
      games,
      clientConnections,
      () => {},
      () => {
        broadcastCount += 1;
      },
    );

    assert.equal(seatView(game, 0).empty, false);
    assert.equal(seatView(game, 0).disconnected, false);
    assert.equal(broadcastCount, 0);
  });

  it("marks an MTT table seat connected when the player opens the lobby", () => {
    const game = PokerGame.createMttTable({
      tournamentId: "mtt-1",
      tableName: "Table 1",
      startTime: "2026-05-22T20:00:00.000Z",
    });
    game.id = "table-1";
    game.seats[0] = Seat.occupied({ id: "player-1", name: "Player 1" }, 1000);
    game.seats[0].disconnected = true;

    const broadcastedGameIds = [];
    markTournamentPlayerConnected(
      new Map([[game.id, game]]),
      "mtt-1",
      { id: "player-1", name: "Player 1" },
      (gameId) => broadcastedGameIds.push(gameId),
    );

    assert.equal(seatView(game, 0).disconnected, false);
    assert.deepEqual(broadcastedGameIds, [game.id]);
  });

  /**
   * @param {{ gameId?: string, tournamentId?: string, user: { id: string, name: string } }} conn
   * @param {Map<string, import("../../src/backend/poker/game.js").Game>} games
   * @param {Map<unknown, unknown>} [clientConnections]
   */
  function disconnect(conn, games, clientConnections = new Map()) {
    /** @type {string[]} */
    const broadcasts = [];
    handlePlayerDisconnected(
      conn,
      games,
      /** @type {any} */ (clientConnections),
      () => {},
      (gameId) => broadcasts.push(gameId),
    );
    return broadcasts;
  }

  it("changes no table when a lobby socket closes", () => {
    const conn = { tournamentId: "mtt-1", user: { id: "p1", name: "P1" } };

    assert.deepEqual(disconnect(conn, new Map()), []);
  });

  it("ignores a socket closing for a table that has since closed", () => {
    const conn = { gameId: "gone", user: { id: "p1", name: "P1" } };

    assert.deepEqual(disconnect(conn, new Map()), []);
  });

  it("marks a seat disconnected while another player's socket stays open", () => {
    const game = createTestGame({ seats: 2 });
    game.id = "table-1";
    game.seats[0] = Seat.occupied({ id: "player-1", name: "Player 1" }, 1000);
    const otherSocket = { readyState: 1 };
    const otherConn = { gameId: game.id, user: { id: "player-2", name: "P2" } };

    disconnect(
      { gameId: game.id, user: { id: "player-1", name: "Player 1" } },
      new Map([[game.id, game]]),
      new Map([[otherSocket, otherConn]]),
    );

    assert.equal(seatView(game, 0).disconnected, true);
  });

  it("marks the player connected only at tables of the tournament they opened", () => {
    const cashGame = createTestGame({ seats: 2 });
    cashGame.id = "cash";
    const otherTournamentTable = PokerGame.createMttTable({
      tournamentId: "mtt-2",
    });
    otherTournamentTable.id = "other";
    for (const game of [cashGame, otherTournamentTable]) {
      game.seats[0] = Seat.occupied({ id: "player-1" }, 1000);
      game.seats[0].disconnected = true;
    }

    const broadcasts = [];
    markTournamentPlayerConnected(
      new Map([
        [cashGame.id, cashGame],
        [otherTournamentTable.id, otherTournamentTable],
      ]),
      "mtt-1",
      { id: "player-1" },
      (gameId) => broadcasts.push(gameId),
    );

    assert.deepEqual(broadcasts, []);
    assert.equal(seatView(cashGame, 0).disconnected, true);
  });

  it("sends a tournament lobby its state as soon as it connects", () => {
    const sent = [];
    const ws = /** @type {import("ws").WebSocket} */ (
      /** @type {unknown} */ ({
        bufferedAmount: 0,
        send: (/** @type {string} */ payload) => sent.push(payload),
      })
    );

    sendInitialTournamentMessage(
      ws,
      { user: { id: "p1", name: "P1" }, tournamentId: "mtt-1" },
      { type: "tournamentState" },
    );

    assert.deepEqual(
      sent.map((payload) => JSON.parse(payload)),
      [{ type: "tournamentState" }],
    );
  });
});
