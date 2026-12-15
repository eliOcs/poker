import { describe, it } from "node:test";
import assert from "node:assert";
import * as TableLog from "../../../src/backend/poker/table-log.js";
import { TABLE_LOG_LIMIT } from "../../../src/shared/table-log.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import { sitOutDisconnectedPlayers } from "../../../src/backend/poker/game-hand-lifecycle.js";
import { seatIndex } from "../../../src/backend/poker/seat-index.js";
import { createHeadsUpGame, createTestGame } from "./test-helpers.js";

/** @param {number} n */
const emote = (n) => ({
  kind: /** @type {const} */ ("emote"),
  seat: /** @type {import('../../../src/backend/poker/seat-index.js').SeatIndex} */ (
    0
  ),
  name: "Alice",
  emoji: `${n}`,
});

describe("table log", () => {
  it("keeps only the latest entries while their ids keep counting", () => {
    /** @type {import('../../../src/backend/poker/table-log.js').TableLogEntry[]} */
    const log = [];
    for (let n = 1; n <= TABLE_LOG_LIMIT + 2; n += 1) {
      TableLog.append(log, emote(n));
    }

    assert.equal(log.length, TABLE_LOG_LIMIT);
    assert.deepEqual([log[0]?.id, log.at(-1)?.id], [3, TABLE_LOG_LIMIT + 2]);
    assert.deepEqual(
      TableLog.entriesAfter(log, TABLE_LOG_LIMIT + 1).map(({ id }) => id),
      [TABLE_LOG_LIMIT + 2],
    );
  });
});

describe("logging who plays at the table", () => {
  const FIRST = seatIndex(0);
  const changes = (game) =>
    game.tableLog.map(({ name, change, amount }) =>
      amount === undefined
        ? `${name} ${change}`
        : `${name} ${change} ${amount}`,
    );

  it("logs a player joining, buying in, sitting out and in, and leaving", () => {
    const game = createTestGame();
    Actions.sit(game, { seat: FIRST, player: { id: "alice", name: "Alice" } });
    Actions.buyIn(game, { seat: FIRST, amount: 100 });
    Actions.sitOut(game, { seat: FIRST });
    Actions.sitIn(game, { seat: FIRST });
    Actions.sitOut(game, { seat: FIRST });
    Actions.leave(game, { seat: FIRST });

    assert.deepEqual(changes(game), [
      "Alice join",
      `Alice buyIn ${100 * game.blinds.big}`,
      "Alice sitOut",
      "Alice sitIn",
      "Alice sitOut",
      "Alice leave",
    ]);
  });

  it("logs a sit out asked for during a hand once the hand ends", () => {
    const game = createHeadsUpGame();
    Actions.startHand(game);
    game.hand.phase = "preflop";
    Actions.sitOut(game, { seat: FIRST });
    assert.deepEqual(game.tableLog, []);

    Actions.endHand(game);

    assert.deepEqual(changes(game), ["undefined sitOut"]);
  });

  it("logs a player sitting back in before their sit out takes a hand", () => {
    const game = createHeadsUpGame();
    Seat.sitOut(Seat.occupiedAt(game.seats, FIRST));
    game.hand.phase = "preflop";

    Actions.sitIn(game, { seat: FIRST });

    assert.deepEqual(changes(game), ["undefined sitIn"]);
  });

  it("logs the players sat out for losing their connection", () => {
    const game = createHeadsUpGame();
    Seat.occupiedAt(game.seats, FIRST).disconnected = true;

    sitOutDisconnectedPlayers(game);

    assert.deepEqual(changes(game), ["undefined sitOut"]);
  });
});
