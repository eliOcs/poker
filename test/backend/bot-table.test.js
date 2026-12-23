import * as Seat from "../../src/backend/poker/seat.js";
import { describe, it, afterEach } from "node:test";
import assert from "node:assert";
import { stripVTControlCharacters } from "node:util";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Actions from "../../src/backend/poker/actions.js";
import { finishCollectBets } from "../../src/backend/poker/game-flow.js";
import {
  buildEngineRequest,
  createBotTable,
  isBotTableLearner,
  sampleStrategy,
  toBotAction,
} from "../../src/backend/bot-table.js";
import { seatView, spectatorView } from "./poker/test-helpers.js";
import {
  LEARNER,
  act,
  dealtTable,
  drivenTable,
  releaseDrivenTables,
  settleEngineAnswers,
} from "./bot-table-harness.js";

describe("bot table", () => {
  /** @type {import('../../src/backend/poker/game.js').Game|undefined} */
  let game;

  afterEach(() => {
    releaseDrivenTables();
    if (game) PokerGame.stopGameTick(game);
  });

  it("seats the learner and five different bots at 100 BB, ready to deal", () => {
    game = createBotTable(LEARNER);

    assert.strictEqual(game.kind, "bots");
    assert.deepStrictEqual(spectatorView(game).blinds, {
      ante: 0,
      small: 50,
      big: 100,
    });
    assert.strictEqual(spectatorView(game).countdown, 5);
    const seats = spectatorView(game).seats.map((seat) => {
      assert.ok(!seat.empty);
      return { stack: seat.stack, sittingOut: seat.sittingOut };
    });
    assert.deepStrictEqual(
      seats,
      Array(6).fill({ stack: 10000, sittingOut: false }),
    );
    const players = spectatorView(game).seats.map(
      (seat) => !seat.empty && seat.player,
    );
    assert.deepStrictEqual(players[0], LEARNER);
    const bots = players.slice(1);
    assert.ok(bots.every((player) => player && player.bot === true));
    assert.strictEqual(new Set(bots.map((player) => player.id)).size, 5);
    assert.ok(isBotTableLearner(game, LEARNER.id));
    assert.ok(!isBotTableLearner(game, players[1].id));
  });

  it("describes the hand so far as the acting bot may know it", () => {
    game = dealtTable();
    act(game, "raise", { amount: 250 });
    act(game, "fold");

    const seat5 = /** @type {any} */ (game.seats[5]);
    assert.deepStrictEqual(buildEngineRequest(game, 5), {
      button: 0,
      stacks: Array(6).fill(10000),
      seat: 5,
      hole: seat5.cards,
      board: [],
      actions: [{ type: "raise", to: 250 }, { type: "fold" }],
    });
  });

  it("describes later streets with the board, and checks as calls", () => {
    game = dealtTable();
    for (let i = 0; i < 5; i += 1) act(game, "call");
    act(game, "check");
    finishCollectBets(game);

    const seat = spectatorView(game).hand.actingSeat;
    assert.strictEqual(spectatorView(game).board.cards.length, 3);
    assert.deepStrictEqual(buildEngineRequest(game, seat), {
      button: 0,
      stacks: Array(6).fill(10000),
      seat,
      hole: seatView(game, seat).cards,
      board: spectatorView(game).board.cards,
      actions: Array(6).fill({ type: "call" }),
    });
  });

  it("samples a mixed strategy by its probabilities", () => {
    const strategy = [
      { type: "fold", p: 0.25 },
      { type: "call", p: 0.5 },
      { type: "raise", to: 300, p: 0.25 },
    ];

    assert.deepStrictEqual(
      [0, 0.24, 0.25, 0.74, 0.75, 0.99].map(
        (r) => sampleStrategy(strategy, r).type,
      ),
      ["fold", "fold", "call", "call", "raise", "raise"],
    );
  });

  it("never samples a choice the strategy gives no probability", () => {
    assert.deepStrictEqual(
      [
        sampleStrategy(
          [
            { type: "fold", p: 0 },
            { type: "call", p: 1 },
          ],
          0,
        ),
        sampleStrategy(
          [
            { type: "fold", p: 0.5 },
            { type: "call", p: 0 },
            { type: "raise", to: 300, p: 0.5 },
          ],
          0.5,
        ),
      ].map((choice) => choice.type),
      ["call", "raise"],
    );
  });

  it("samples the only choice even when its probability is too small to scale", () => {
    const choice = sampleStrategy([{ type: "call", p: 5e-324 }], 0.75);

    assert.deepStrictEqual(choice, { type: "call", p: 5e-324 });
  });

  it("turns engine actions into legal table actions", () => {
    game = dealtTable();

    assert.deepStrictEqual(toBotAction(game, 3, { type: "fold" }), {
      action: "fold",
    });
    assert.deepStrictEqual(toBotAction(game, 3, { type: "call" }), {
      action: "call",
    });
    assert.deepStrictEqual(toBotAction(game, 3, { type: "raise", to: 250 }), {
      action: "raise",
      amount: 250,
    });
    assert.deepStrictEqual(
      toBotAction(game, 3, { type: "raise", to: 150 }),
      { action: "raise", amount: 200 },
      "below the minimum raise",
    );
    assert.deepStrictEqual(
      toBotAction(game, 3, { type: "raise", to: 599 }),
      { action: "raise", amount: 600 },
      "pot-fraction sizes round to the table's 50 chip",
    );
    assert.deepStrictEqual(toBotAction(game, 3, { type: "raise", to: 10000 }), {
      action: "allIn",
    });
    assert.deepStrictEqual(
      toBotAction(game, 3, { type: "raise", to: 9990 }),
      { action: "allIn" },
      "a size that rounds to the whole stack",
    );

    act(game, "call");
    act(game, "call");
    act(game, "call");
    act(game, "call");
    act(game, "call");
    assert.strictEqual(spectatorView(game).hand.actingSeat, 2);
    assert.deepStrictEqual(toBotAction(game, 2, { type: "fold" }), {
      action: "check",
    });
    assert.deepStrictEqual(toBotAction(game, 2, { type: "call" }), {
      action: "check",
    });
  });

  it("calls when the engine would raise again after a short all-in", () => {
    game = dealtTable();
    /** @type {any} */ (game.seats[4]).stack = 550;
    act(game, "raise", { amount: 400 });
    act(game, "allIn");
    for (let folds = 0; folds < 4; folds++) act(game, "fold");

    assert.strictEqual(spectatorView(game).hand.actingSeat, 3);
    assert.deepStrictEqual(toBotAction(game, 3, { type: "raise", to: 1000 }), {
      action: "call",
    });
  });

  it("bets rather than raises when nobody has bet", () => {
    game = dealtTable();
    game.hand.currentBet = 0;
    /** @type {any} */ (game.seats[3]).bet = 0;

    assert.deepStrictEqual(toBotAction(game, 3, { type: "raise", to: 60 }), {
      action: "bet",
      amount: 100,
    });
  });

  it("plays every bot seat until the learner is to act, then asks about the learner's spot", async (t) => {
    game = dealtTable();
    const { requests, drive, waitFor } = drivenTable(
      t,
      async () => ({ strategy: [{ type: "call", p: 1 }], source: "blueprint" }),
      game,
    );

    drive(game.id);
    await waitFor(() => requests.length === 4);

    assert.deepStrictEqual(
      requests.map((request) => request.seat),
      [3, 4, 5, 0],
    );
    assert.deepStrictEqual(
      requests.map((request) => request.actions.length),
      [0, 1, 2, 3],
    );
    assert.deepStrictEqual(
      spectatorView(game)
        .seats.slice(3)
        .map((seat) => !seat.empty && seat.bet),
      [100, 100, 100],
    );
  });

  it("grades the learner's action against the engine's strategy for that spot", async (t) => {
    game = dealtTable();
    const { requests, drive, waitFor } = drivenTable(
      t,
      async (request) => ({
        strategy:
          request.seat === 0
            ? [
                { type: "fold", p: 0.25 },
                { type: "call", p: 0.25 },
                { type: "raise", to: 250, p: 0.5 },
              ]
            : [{ type: "call", p: 1 }],
        source: "blueprint",
      }),
      game,
    );
    drive(game.id);
    await waitFor(() => requests.some((request) => request.seat === 0));
    await settleEngineAnswers();

    act(game, "raise", { amount: 250 });
    drive(game.id);

    const learner = seatView(game, 0);
    assert.ok(!learner.empty);
    assert.deepStrictEqual(learner.decisionFeedback, {
      grade: "optimal",
      strategy: [
        { action: "fold", frequency: 0.25 },
        { action: "call", frequency: 0.25 },
        { action: "raise", to: 250, frequency: 0.5 },
      ],
      chosen: 2,
    });
  });

  it("grades a learner who acts before the engine answers", async (t) => {
    game = dealtTable();
    /** @type {(decision: import('../../src/backend/bot-engine.js').EngineDecision) => void} */
    let answerLearner = () => {};
    const { requests, drive, waitFor } = drivenTable(
      t,
      (request) =>
        request.seat === 0
          ? new Promise((resolve) => {
              answerLearner = resolve;
            })
          : Promise.resolve({
              strategy: [{ type: "call", p: 1 }],
              source: "blueprint",
            }),
      game,
    );
    drive(game.id);
    await waitFor(() => requests.some((request) => request.seat === 0));

    act(game, "fold");
    drive(game.id);
    answerLearner({
      strategy: [
        { type: "fold", p: 0.01 },
        { type: "call", p: 0.99 },
      ],
      source: "blueprint",
    });

    await waitFor(() => {
      const learner = game && seatView(game, 0);
      return Boolean(learner && !learner.empty && learner.decisionFeedback);
    });
    const learner = seatView(game, 0);
    assert.ok(!learner.empty);
    assert.strictEqual(learner.decisionFeedback?.grade, "suboptimal");
  });

  it("grades a learner's pre-action, played as their turn opens", async (t) => {
    game = dealtTable();
    const { requests, drive, waitFor } = drivenTable(
      t,
      async (request) => ({
        strategy:
          request.seat === 0
            ? [
                { type: "fold", p: 0.99 },
                { type: "call", p: 0.01 },
              ]
            : [{ type: "call", p: 1 }],
        source: "blueprint",
      }),
      game,
    );
    const learnerSeat =
      /** @type {import('../../src/backend/poker/seat.js').OccupiedSeat} */ (
        game.seats[0]
      );
    learnerSeat.preAction = { type: "callAmount", amount: 100 };

    drive(game.id);
    await waitFor(() => {
      const learner = game && seatView(game, 0);
      return Boolean(learner && !learner.empty && learner.decisionFeedback);
    });

    assert.ok(requests.some((request) => request.seat === 0));
    const learner = seatView(game, 0);
    assert.ok(!learner.empty);
    assert.strictEqual(learner.bet, 100);
    assert.strictEqual(learner.decisionFeedback?.grade, "suboptimal");
  });

  it("waits for the learner however long they take to act", async (t) => {
    game = dealtTable();
    const { drive, waitFor } = drivenTable(
      t,
      async () => ({ strategy: [{ type: "call", p: 1 }], source: "blueprint" }),
      game,
    );
    drive(game.id);
    await waitFor(() => {
      const learner = game && seatView(game, 0);
      return Boolean(
        learner &&
        !learner.empty &&
        learner.actions.some((action) => action.action === "fold"),
      );
    });

    for (let second = 0; second < 10 * 60; second += 1) {
      t.mock.timers.tick(1000);
      await settleEngineAnswers();
    }

    const learner = seatView(game, 0);
    assert.ok(!learner.empty);
    assert.strictEqual(learner.folded, false);
    assert.strictEqual(spectatorView(game).hand.actingSeat, 0);
    assert.ok(learner.actions.some((action) => action.action === "fold"));
  });

  it("logs each decision with all a replay needs", async (t) => {
    const consoleLog = t.mock.method(console, "log", () => {});
    game = dealtTable();
    const strategy = [
      { type: "fold", p: 0.25 },
      { type: "raise", to: 250, p: 0.75 },
    ];
    const { requests, drive, waitFor } = drivenTable(
      t,
      async () => ({ strategy, source: "blueprint" }),
      game,
    );

    drive(game.id);
    await waitFor(() => {
      const learner = game && seatView(game, 0);
      return Boolean(learner && !learner.empty && learner.isActing);
    });

    const engines = consoleLog.mock.calls
      .map((call) => stripVTControlCharacters(String(call.arguments[0])))
      .filter((line) => line.includes(" bot_action "))
      .map((line) => {
        const field = line.split(" ").find((f) => f.startsWith("engine="));
        return JSON.parse(/** @type {string} */ (field).slice(7));
      });
    assert.deepStrictEqual(
      engines.map((engine) => engine.request),
      requests.filter((request) => request.seat !== 0),
    );
    for (const engine of engines) {
      assert.deepStrictEqual(engine.strategy, strategy);
      assert.strictEqual(engine.source, "blueprint");
      assert.deepStrictEqual(
        engine.choice,
        sampleStrategy(strategy, engine.sample),
      );
    }
  });

  it("checks, or folds when it cannot, if the engine fails", async (t) => {
    game = dealtTable();
    const { drive, waitFor } = drivenTable(
      t,
      () => Promise.reject(new Error("bot engine exited")),
      game,
    );

    drive(game.id);
    await waitFor(() => {
      const learner = game && seatView(game, 0);
      return Boolean(learner && !learner.empty && learner.isActing);
    });

    assert.deepStrictEqual(
      spectatorView(game)
        .seats.slice(3)
        .map((seat) => !seat.empty && seat.folded),
      [true, true, true],
    );
  });

  it("asks once per decision and drops answers for a table that ended", async (t) => {
    game = dealtTable();
    /** @type {(decision: any) => void} */
    let answer = () => {};
    const { games, requests, drive, waitFor } = drivenTable(
      t,
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
      game,
    );

    drive(game.id);
    await waitFor(() => requests.length === 1);
    drive(game.id);
    games.delete(game.id);
    answer({ strategy: [{ type: "call", p: 1 }], source: "blueprint" });
    await settleEngineAnswers();

    assert.strictEqual(requests.length, 1);
    assert.strictEqual(spectatorView(game).hand.actingSeat, 3);
  });

  it("deals again once a disconnected learner sits back in", (t) => {
    game = createBotTable(LEARNER);
    delete game.countdown;
    Seat.sitOut(game.seats[0]);
    const { drive } = drivenTable(
      t,
      async () => {
        throw new Error("no decisions while waiting");
      },
      game,
    );

    drive(game.id);
    assert.strictEqual(spectatorView(game).countdown, undefined);

    Actions.sitIn(game, { seat: 0 });
    drive(game.id);
    assert.strictEqual(spectatorView(game).countdown, 5);
  });
});
