import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { createBotTable } from "../../src/backend/bot-table.js";
import { UNAVAILABLE_BOT_ENGINE } from "../../src/backend/bot-engine.js";
import { seatView, spectatorView } from "./poker/test-helpers.js";
import {
  LEARNER,
  act,
  dealtTable,
  drivenTable,
  releaseDrivenTables,
  settleEngineAnswers,
} from "./bot-table-harness.js";

const CALL = /** @type {const} */ ({
  strategy: [{ type: "call", p: 1 }],
  source: "blueprint",
});

/**
 * @param {import('../../src/backend/poker/game.js').Game} game
 * @returns {boolean}
 */
function learnerActs(game) {
  const learner = seatView(game, 0);
  return !learner.empty && learner.isActing;
}

describe("bot table fallbacks", () => {
  /** @type {import('../../src/backend/poker/game.js').Game|undefined} */
  let game;

  afterEach(() => {
    releaseDrivenTables();
    if (game) PokerGame.stopGameTick(game);
  });

  it("checks when it owes nothing and the engine fails", async (t) => {
    t.mock.method(console, "error", () => {});
    const table = dealtTable();
    game = table;
    const { requests, drive, waitFor } = drivenTable(
      t,
      () => Promise.reject(new Error("bot engine exited")),
      table,
    );
    drive(table.id);
    await waitFor(() => requests.some((request) => request.seat === 0));
    await settleEngineAnswers();

    act(table, "call");
    drive(table.id);
    await waitFor(
      () => spectatorView(table).board.cards.length === 3 && learnerActs(table),
    );

    const bigBlind = seatView(table, 2);
    assert.ok(!bigBlind.empty && !bigBlind.folded);
  });

  it("folds bots facing a bet at a table recovered without an engine", async (t) => {
    t.mock.method(console, "error", () => {});
    const table = dealtTable();
    game = table;
    const { drive, waitFor } = drivenTable(
      t,
      UNAVAILABLE_BOT_ENGINE.decide,
      table,
    );

    drive(table.id);
    await waitFor(() => learnerActs(table));

    assert.deepEqual(
      [3, 4, 5].map((seat) => seatView(table, seat).folded),
      [true, true, true],
    );
  });

  it("grades a big blind who checks their option", async (t) => {
    const table = createBotTable(LEARNER);
    game = table;
    delete table.countdown;
    table.button = 4;
    PokerGame.startHand(table);
    const { requests, drive, waitFor } = drivenTable(
      t,
      async () => CALL,
      table,
    );
    drive(table.id);
    await waitFor(() => requests.some((request) => request.seat === 0));
    await settleEngineAnswers();

    act(table, "check");
    drive(table.id);

    const learner = seatView(table, 0);
    assert.ok(!learner.empty);
    assert.equal(learner.decisionFeedback?.grade, "optimal");
  });

  /**
   * Deals a table whose engine holds its advice for the learner until
   * answered, then waits for the learner's turn.
   * @param {import('node:test').TestContext} t
   * @param {import('../../src/backend/poker/game.js').Game} [table]
   */
  async function tableAwaitingAdvice(t, table = dealtTable()) {
    game = table;
    /** @type {((decision: typeof CALL) => void)[]} */
    const learnerAnswers = [];
    const driven = drivenTable(
      t,
      (request) =>
        request.seat === 0
          ? new Promise((resolve) => {
              learnerAnswers.push(resolve);
            })
          : Promise.resolve(CALL),
      table,
    );
    driven.drive(table.id);
    await driven.waitFor(() =>
      driven.requests.some((request) => request.seat === 0),
    );
    return { table, ...driven, answer: () => learnerAnswers[0]?.(CALL) };
  }

  it("drops advice for a table that ended", async (t) => {
    const { table, games, answer } = await tableAwaitingAdvice(t);

    act(table, "fold");
    games.delete(table.id);
    answer();
    await settleEngineAnswers();

    const learner = seatView(table, 0);
    assert.ok(!learner.empty);
    assert.equal(learner.decisionFeedback, undefined);
  });

  it("drops advice that arrives once the next hand is dealt", async (t) => {
    const firstToAct = createBotTable(LEARNER);
    delete firstToAct.countdown;
    firstToAct.button = 3;
    PokerGame.startHand(firstToAct);
    const { table, answer, drive, waitFor } = await tableAwaitingAdvice(
      t,
      firstToAct,
    );
    act(table, "fold");
    drive(table.id);
    await waitFor(() => spectatorView(table).handNumber === 2, {
      seconds: 60,
    });

    answer();
    drive(table.id);
    await waitFor(() => learnerActs(table));

    const learner = seatView(table, 0);
    assert.ok(!learner.empty);
    assert.equal(learner.decisionFeedback, undefined);
  });

  it("leaves a cash table that could deal alone", (t) => {
    const cashGame = PokerGame.create({ kind: "cash" });
    game = cashGame;
    cashGame.seats[0] = Seat.occupied({ id: "alice", name: "Alice" }, 10000);
    cashGame.seats[1] = Seat.occupied({ id: "bob", name: "Bob" }, 10000);
    const { requests, drive } = drivenTable(t, async () => CALL, cashGame);

    drive(cashGame.id);

    assert.deepEqual(requests, []);
    assert.equal(spectatorView(cashGame).countdown, undefined);
  });
});
