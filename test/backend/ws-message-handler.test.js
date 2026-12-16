import { describe, it } from "node:test";
import assert from "node:assert";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { createMessageHandler } from "../../src/backend/ws-message-handler.js";
import { createRateLimiter } from "../../src/backend/rate-limit.js";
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

  return {
    broadcasts,
    game,
    /** @param {string} message - sent as the Buffer ws delivers */
    handler: (message) => handler(Buffer.from(message), false),
    /** @param {number[]} bytes - sent as a binary message */
    sendClip: (bytes) => handler(Buffer.from(bytes), true),
    player,
    rateLimitChecks,
    user,
    ws,
  };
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

    handler(Buffer.from(JSON.stringify({ action: "ping" })));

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
    assert.equal(ctx.ws.sent.length, 1);
    assert.match(ctx.ws.sent[0].error.message, /must not be empty/);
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

  it("rejects table talk at a bot table, where nobody would read or hear it", () => {
    const ctx = createHandlerContext({
      game: PokerGame.create({ kind: "bots" }),
    });
    ctx.game.seats[0] = Seat.occupied(ctx.player, 1_000);

    ctx.handler(
      JSON.stringify({ action: "chat", message: "Hello bots", actionId: "a1" }),
    );
    ctx.handler(JSON.stringify({ action: "emote", emoji: "👋" }));
    ctx.sendClip([1]);

    assert.deepEqual(ctx.broadcasts, []);
    assert.deepEqual(ctx.ws.sent, [
      {
        type: "actionResult",
        actionId: "a1",
        accepted: false,
        error: { message: "this table has no chat or emotes" },
      },
      { error: { message: "this table has no chat or emotes" } },
      { error: { message: "this table has no voice chat" } },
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

    ctx.handler(JSON.stringify({ action: "rebuy" }));

    assert.deepEqual(managedBroadcasts, [ctx.game.id]);
    assert.deepEqual(ctx.broadcasts, []);
    assert.deepEqual(ctx.ws.sent, []);
  });

  it("refuses an action no client may send", () => {
    let managed = false;
    const ctx = createHandlerContext({
      handleManagedTableAction: () => (managed = true),
    });

    ctx.handler(JSON.stringify({ action: "endHand", actionId: "a1" }));

    assert.equal(managed, false);
    assert.equal(ctx.broadcasts.length, 0);
    assert.equal(ctx.ws.sent.length, 1);
    assert.equal(ctx.ws.sent[0].actionId, "a1");
    assert.match(ctx.ws.sent[0].error.message, /at action/);
  });

  it("refuses a rebuy at a table with no rebuy decision", () => {
    const ctx = createHandlerContext();

    ctx.handler(JSON.stringify({ action: "rebuy", actionId: "a1" }));

    assert.equal(ctx.broadcasts.length, 0);
    assert.match(ctx.ws.sent[0].error.message, /no rebuy decision/);
  });

  it("acts only on the sender's own seat, whatever seat the message names", (t) => {
    const ctx = createHandlerContext();
    t.after(() => PokerGame.stopGameTick(ctx.game));
    const other = { id: "player-2", name: "Player 2" };
    ctx.game.seats[0] = Seat.occupied(other, 1_000);
    ctx.game.seats[1] = Seat.occupied(ctx.player, 1_000);
    ctx.game.hand.phase = "flop";
    ctx.game.hand.turn = { seat: 0, open: true };

    ctx.handler(JSON.stringify({ action: "fold", seat: 0 }));
    ctx.handler(JSON.stringify({ action: "sitOut", seat: 0 }));

    assert.match(ctx.ws.sent[0].error.message, /not your turn/);
    assert.equal(seatView(ctx.game, 0).folded, false);
    assert.equal(seatView(ctx.game, 0).pendingSitOut, false);
    assert.equal(seatView(ctx.game, 1).pendingSitOut, true);
  });

  it("refuses a buy-in outside the range the table offers", () => {
    const ctx = createHandlerContext();
    ctx.game.seats[0] = Seat.occupied(ctx.player, 0);
    Seat.sitOut(ctx.game.seats[0]);

    for (const amount of [19, 101, 1_000_000, "50"]) {
      ctx.handler(JSON.stringify({ action: "buyIn", amount }));
    }

    assert.equal(seatView(ctx.game, 0).stack, 0);
    assert.equal(ctx.ws.sent.length, 4);
  });

  it("refuses to toggle a card the player does not hold", () => {
    const ctx = createHandlerContext();

    for (const card of [2, "1", undefined]) {
      ctx.handler(JSON.stringify({ action: "toggleShowCard", card }));
    }

    assert.deepEqual(
      ctx.ws.sent.map(({ error }) => /at card/.test(error.message)),
      [true, true, true],
    );
  });

  it("refuses a bet that is not a whole number of cents, or is negative", () => {
    const ctx = createHandlerContext();

    for (const amount of ["500", 50.5, -100, undefined]) {
      ctx.handler(JSON.stringify({ action: "bet", amount }));
    }

    assert.deepEqual(
      ctx.ws.sent.map(({ error }) => /at amount/.test(error.message)),
      [true, true, true, true],
    );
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

    ctx.handler(JSON.stringify({ action: "rebuy", amount: 500 }));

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

  it("broadcasts a seated player's emote and refuses blank table talk", () => {
    const ctx = createHandlerContext();
    ctx.game.seats[0] = Seat.occupied(ctx.player, 1_000);

    ctx.handler(JSON.stringify({ action: "emote", emoji: " 🎉 " }));
    ctx.handler(JSON.stringify({ action: "emote", emoji: "  " }));
    ctx.handler(JSON.stringify({ action: "emote", emoji: 5 }));
    ctx.handler(JSON.stringify({ action: "chat", message: 5 }));
    ctx.handler(JSON.stringify({ action: "chat", message: "   " }));

    assert.deepEqual(ctx.broadcasts, [
      {
        type: "social",
        gameId: ctx.game.id,
        action: "emote",
        seat: 0,
        emoji: "🎉",
      },
    ]);
    assert.equal(ctx.ws.sent.filter(({ error }) => error).length, 4);
  });

  it("logs table talk under the speaker's seat and name", () => {
    const ctx = createHandlerContext();
    ctx.game.seats[2] = Seat.occupied(ctx.player, 1_000);

    ctx.handler(JSON.stringify({ action: "chat", message: "nice hand" }));
    ctx.handler(JSON.stringify({ action: "emote", emoji: "😂" }));

    assert.deepEqual(ctx.game.tableLog, [
      { id: 1, kind: "chat", seat: 2, name: "Player 1", message: "nice hand" },
      { id: 2, kind: "emote", seat: 2, name: "Player 1", emoji: "😂" },
    ]);
  });

  it("plays a seated player's clip to the table and logs it, one at a time", (t) => {
    t.mock.timers.enable({ apis: ["Date"] });
    const ctx = createHandlerContext();
    ctx.game.seats[2] = Seat.occupied(ctx.player, 1_000);

    ctx.sendClip([1, 2, 3]);
    t.mock.timers.tick(1_999);
    ctx.sendClip([4]);
    t.mock.timers.tick(1);
    ctx.sendClip([5]);

    assert.deepEqual(
      ctx.broadcasts,
      [[1, 2, 3], [5]].map((bytes) => ({
        type: "voice",
        gameId: ctx.game.id,
        seat: 2,
        speakerId: ctx.player.id,
        clip: Buffer.from(bytes),
      })),
    );
    assert.deepEqual(ctx.ws.sent, [
      { error: { message: "wait a moment before talking again" } },
    ]);
    assert.deepEqual(
      ctx.game.tableLog.map(({ kind, seat, name }) => [kind, seat, name]),
      [
        ["voice", 2, "Player 1"],
        ["voice", 2, "Player 1"],
      ],
    );
  });

  it("ignores table talk and pre-actions from a player without a seat", () => {
    const ctx = createHandlerContext();

    ctx.sendClip([1]);
    ctx.handler(JSON.stringify({ action: "chat", message: "hello" }));
    ctx.handler(JSON.stringify({ action: "clearPreAction" }));

    assert.deepEqual(ctx.broadcasts, []);
    assert.deepEqual(ctx.ws.sent, []);
    assert.deepEqual(ctx.game.tableLog, []);
  });

  it("sets and clears a pre-action while another player acts", () => {
    const ctx = createHandlerContext();
    ctx.game.seats[0] = Seat.occupied(ctx.player, 1_000);
    ctx.game.hand.phase = "flop";

    ctx.handler(
      JSON.stringify({ action: "preAction", type: "callAmount", amount: 50 }),
    );
    assert.deepEqual(seatView(ctx.game, 0).preAction, {
      type: "callAmount",
      amount: 50,
    });
    ctx.handler(JSON.stringify({ action: "preAction", type: "checkFold" }));
    assert.deepEqual(seatView(ctx.game, 0).preAction, { type: "checkFold" });
    ctx.handler(JSON.stringify({ action: "clearPreAction" }));
    assert.equal(seatView(ctx.game, 0).preAction, undefined);
  });

  for (const preAction of [
    { type: "raiseAny" },
    { type: "callAmount" },
    { type: "callAmount", amount: -50 },
    { type: "callAmount", amount: "50" },
  ]) {
    it(`refuses the pre-action ${JSON.stringify(preAction)}`, () => {
      const ctx = createHandlerContext();
      ctx.game.seats[0] = Seat.occupied(ctx.player, 1_000);
      ctx.game.hand.phase = "flop";

      ctx.handler(JSON.stringify({ action: "preAction", ...preAction }));

      assert.equal(seatView(ctx.game, 0).preAction, undefined);
      assert.equal(ctx.ws.sent.length, 1);
      assert.ok(ctx.ws.sent[0].error.message);
    });
  }

  for (const [field, message] of /** @type {const} */ ([
    [{ actionId: 5 }, /expected string[^]*at actionId/],
    [{ pingId: 5 }, /expected string[^]*at pingId/],
    [{ pingId: " " }, /must not be empty[^]*at pingId/],
  ])) {
    it(`refuses ${JSON.stringify(field)} at the boundary`, () => {
      const ctx = createHandlerContext();

      ctx.handler(JSON.stringify({ action: "ping", ...field }));

      assert.equal(ctx.ws.sent.length, 1);
      assert.match(ctx.ws.sent[0].error.message, message);
    });
  }

  it("refuses game actions on a tournament lobby connection", () => {
    const ctx = createHandlerContext({ game: null });

    ctx.handler(JSON.stringify({ action: "fold", actionId: "a1" }));
    ctx.sendClip([1]);

    const message =
      "game actions are unavailable on tournament lobby connections";
    assert.deepEqual(ctx.ws.sent, [
      {
        type: "actionResult",
        actionId: "a1",
        accepted: false,
        error: { message },
      },
      { error: { message } },
    ]);
  });

  it("refuses an action over the rate limit", () => {
    const ctx = createHandlerContext({
      actionRateLimiter: createRateLimiter({ maxActions: 1 }),
    });

    ctx.handler(JSON.stringify({ action: "ping" }));
    ctx.handler(JSON.stringify({ action: "ping" }));

    assert.deepEqual(ctx.ws.sent.at(-1), {
      error: { message: "Too many requests" },
    });
  });
});
