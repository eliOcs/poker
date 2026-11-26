import { describe, it } from "node:test";
import assert from "node:assert";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { createMessageHandler } from "../../src/backend/ws-message-handler.js";
import { seatView } from "./poker/test-helpers.js";

function createWs() {
  return {
    sent: [],
    send(payload) {
      this.sent.push(JSON.parse(payload));
    },
  };
}

function createHandlerContext({
  game = PokerGame.create(),
  handleManagedTableAction,
  actionRateLimiter,
} = {}) {
  const ws = createWs();
  const user = { id: "player-1", name: "Player 1" };
  const player = { id: user.id, name: user.name };
  const broadcasts = [];
  const rateLimitChecks = [];
  const handler = createMessageHandler({
    ws,
    user,
    game,
    gameId: game?.id,
    conn: { user, gameId: game?.id },
    player,
    playerRateLimitKey: `player:${player.id}`,
    actionRateLimiter: actionRateLimiter ?? {
      check(key, options) {
        rateLimitChecks.push({ key, options });
        return {};
      },
    },
    broadcastGameMessage(message) {
      broadcasts.push(message);
      return { recipients: 1, maxPayloadBytes: 100 };
    },
    broadcastGameStateMessage: () => {},
    handleManagedTableAction,
  });

  return { broadcasts, game, handler, player, rateLimitChecks, user, ws };
}

describe("ws-message-handler", () => {
  for (const requestedSeat of [0, 5, -1, "invalid", null]) {
    it(`ignores requested seat ${JSON.stringify(requestedSeat)} when joining`, () => {
      const ctx = createHandlerContext();
      ctx.game.seats[0] = Seat.occupied({ id: "other-player" }, 1_000);

      ctx.handler(JSON.stringify({ action: "sit", seat: requestedSeat }));

      assert.equal(seatView(ctx.game, 1).empty, false);
      assert.equal(seatView(ctx.game, 1).player.id, ctx.player.id);
      assert.equal(seatView(ctx.game, 0).player.id, "other-player");
      assert.deepEqual(ctx.ws.sent, []);
    });
  }

  it("rejects joining a full table even with a requested seat", () => {
    const ctx = createHandlerContext();
    ctx.game.seats = ctx.game.seats.map((_, index) =>
      Seat.occupied({ id: `other-${index}` }, 1_000),
    );

    ctx.handler(JSON.stringify({ action: "sit", seat: 0 }));

    assert.deepEqual(ctx.ws.sent, [{ error: { message: "no empty seats" } }]);
    assert.equal(
      PokerGame.findPlayerSeatIndex(ctx.game, ctx.player),
      undefined,
    );
  });

  it("responds to ping on tournament lobby connections", () => {
    const ws = createWs();
    const handler = createMessageHandler({
      ws,
      user: { id: "player-1", name: "Player 1" },
      game: null,
      gameId: null,
      conn: { user: { id: "player-1", name: "Player 1" } },
      player: { id: "player-1", name: "Player 1" },
      playerRateLimitKey: "player:player-1",
      actionRateLimiter: {
        check() {
          return {};
        },
      },
      broadcastGameMessage: () => ({ recipients: 0, maxPayloadBytes: 0 }),
      broadcastGameStateMessage: () => {},
    });

    handler(JSON.stringify({ action: "ping" }));

    assert.deepEqual(ws.sent, [{ type: "pong" }]);
  });

  it("echoes ping correlation IDs", () => {
    const ctx = createHandlerContext();

    ctx.handler(JSON.stringify({ action: "ping", pingId: "ping-1" }));

    assert.deepEqual(ctx.ws.sent, [{ type: "pong", pingId: "ping-1" }]);
  });

  it("keeps generic poker actions on their existing path", () => {
    const ctx = createHandlerContext();

    ctx.handler(JSON.stringify({ action: "sit", seat: 2 }));

    assert.equal(seatView(ctx.game, 0).empty, false);
    assert.equal(seatView(ctx.game, 2).empty, true);
    assert.deepEqual(ctx.broadcasts, [
      { type: "gameState", gameId: ctx.game.id },
    ]);
    assert.deepEqual(ctx.ws.sent, []);
  });

  it("acknowledges correlated actions after dispatch", () => {
    const ctx = createHandlerContext();

    ctx.handler(
      JSON.stringify({ action: "sit", seat: 2, actionId: "action-1" }),
    );

    assert.equal(seatView(ctx.game, 0).empty, false);
    assert.deepEqual(ctx.ws.sent, [
      { type: "actionResult", actionId: "action-1", accepted: true },
    ]);
  });

  it("correlates rejected actions", () => {
    const ctx = createHandlerContext();

    ctx.handler(
      JSON.stringify({ action: "unknownAction", actionId: "action-2" }),
    );

    assert.deepEqual(ctx.ws.sent[0], {
      type: "actionResult",
      actionId: "action-2",
      accepted: false,
      error: { message: ctx.ws.sent[0].error.message },
    });
  });

  it("rejects empty action correlation IDs at the boundary", () => {
    const ctx = createHandlerContext();

    ctx.handler(JSON.stringify({ action: "sit", seat: 2, actionId: "" }));

    assert.equal(seatView(ctx.game, 2).empty, true);
    assert.deepEqual(ctx.ws.sent, [
      { error: { message: "actionId must not be empty" } },
    ]);
  });

  it("rejects a pre-action from a player with no hand to play", () => {
    const ctx = createHandlerContext();
    ctx.game.seats[0] = Seat.occupied(ctx.player, 1_000);

    ctx.handler(JSON.stringify({ action: "preAction", type: "checkFold" }));

    assert.equal(seatView(ctx.game, 0).preAction, undefined);
    assert.deepEqual(ctx.ws.sent, [
      { error: { message: "no pre-action to set now" } },
    ]);
  });

  it("keeps social actions on their existing path", () => {
    const ctx = createHandlerContext();
    ctx.game.seats[0] = Seat.occupied(ctx.player, 1_000);

    ctx.handler(JSON.stringify({ action: "chat", message: " Hello table " }));

    assert.deepEqual(ctx.broadcasts, [
      {
        type: "social",
        gameId: ctx.game.id,
        action: "chat",
        seat: 0,
        message: "Hello table",
      },
    ]);
    assert.deepEqual(ctx.ws.sent, []);
  });

  it("rejects social actions at a bot table, where nobody would read them", () => {
    const ctx = createHandlerContext({
      game: PokerGame.create({ kind: "bots" }),
    });
    ctx.game.seats[0] = Seat.occupied(ctx.player, 1_000);

    ctx.handler(
      JSON.stringify({ action: "chat", message: "Hello bots", actionId: "a1" }),
    );
    ctx.handler(JSON.stringify({ action: "emote", emoji: "👋" }));

    assert.deepEqual(ctx.broadcasts, []);
    assert.deepEqual(ctx.ws.sent, [
      {
        type: "actionResult",
        actionId: "a1",
        accepted: false,
        error: { message: "this table has no chat or emotes" },
      },
      { error: { message: "this table has no chat or emotes" } },
    ]);
  });

  it("passes authenticated action context to a managed handler", () => {
    let received;
    const ctx = createHandlerContext({
      handleManagedTableAction(...args) {
        received = args;
        return true;
      },
    });

    ctx.handler(
      JSON.stringify({ action: "managedAction", confirmation: true }),
    );

    assert.deepEqual(received, [
      ctx.player,
      ctx.game,
      "managedAction",
      { confirmation: true },
    ]);
  });

  it("does not dispatch or broadcast a handled action again", () => {
    const managedBroadcasts = [];
    const ctx = createHandlerContext({
      handleManagedTableAction(_player, game) {
        managedBroadcasts.push(game.id);
        return true;
      },
    });

    ctx.handler(JSON.stringify({ action: "managedAction" }));

    assert.deepEqual(managedBroadcasts, [ctx.game.id]);
    assert.deepEqual(ctx.broadcasts, []);
    assert.deepEqual(ctx.ws.sent, []);
  });

  it("preserves generic errors when a managed handler does not handle an action", () => {
    const ctx = createHandlerContext({
      handleManagedTableAction: () => false,
    });

    ctx.handler(JSON.stringify({ action: "unknownAction" }));

    assert.equal(ctx.broadcasts.length, 0);
    assert.equal(ctx.ws.sent.length, 1);
    assert.match(ctx.ws.sent[0].error.message, /unknown action: unknownAction/);
  });

  it("rate limits and canonically logs handled actions", (t) => {
    const calls = [];
    const consoleLog = t.mock.method(console, "log", () => {});
    const ctx = createHandlerContext({
      actionRateLimiter: {
        check(key, options) {
          calls.push({ type: "rateLimit", key, options });
          return { remaining: 4 };
        },
      },
      handleManagedTableAction(player, game, action, args) {
        calls.push({ type: "managed", player, game, action, args });
        return true;
      },
    });

    ctx.handler(JSON.stringify({ action: "managedAction", amount: 500 }));

    assert.deepEqual(
      calls.map((call) => call.type),
      ["rateLimit", "managed"],
    );
    assert.deepEqual(calls[0], {
      type: "rateLimit",
      key: "player:player-1",
      options: { source: "ws-action" },
    });
    assert.equal(consoleLog.mock.calls.length, 1);
    assert.match(consoleLog.mock.calls[0].arguments[0], /ws_action/);
  });
});
