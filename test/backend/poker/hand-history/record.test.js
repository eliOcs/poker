import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as Game from "../../../../src/backend/poker/game.js";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";
import { openTurn } from "../../../../src/backend/poker/game-flow.js";
import { processPokerAction } from "../../../../src/backend/websocket-handler.js";
import * as Seat from "../../../../src/backend/poker/seat.js";
import { createHeadsUpGame, spectatorView } from "../test-helpers.js";

describe("recording a player's action", () => {
  /** @type {import('../../../../src/backend/poker/game.js').Game} */
  let game;

  afterEach(() => {
    Game.stopGameTick(game);
    HandHistory.clearRecorder(game.id);
  });

  it("records going all-in as the raise it makes, marked all-in", () => {
    game = createHeadsUpGame();
    Game.startHand(game);
    openTurn(game);
    const { hand, seats } = spectatorView(game);
    const acting = seats[hand.actingSeat];
    assert.ok(acting && !acting.empty);
    const stack = acting.stack + acting.bet;

    processPokerAction(game, acting.player, { action: "allIn" });

    const actions = HandHistory.captureHand(game).rounds.flatMap(
      (round) => round.actions,
    );
    assert.deepEqual(actions.at(-1), {
      action_number: actions.length,
      player_id: acting.player.id,
      action: "Raise",
      amount: stack / 100,
      is_allin: true,
    });
  });
});

describe("recording who is at the table", () => {
  /** @type {import('../../../../src/backend/poker/game.js').Game} */
  let game;

  afterEach(() => {
    Game.stopGameTick(game);
    HandHistory.clearRecorder(game.id);
  });

  it("marks whether each player at the table sat out of the hand", () => {
    game = createHeadsUpGame();
    game.seats[1] = Seat.occupied({ id: "player3" }, 5000, true);
    Game.startHand(game);

    const players = HandHistory.captureHand(game).players.map(
      ({ id, is_sitting_out }) => ({ id, is_sitting_out }),
    );

    assert.deepEqual(players, [
      { id: "player1", is_sitting_out: false },
      { id: "player3", is_sitting_out: true },
      { id: "player2", is_sitting_out: false },
    ]);
  });

  it("lists a player sitting out without chips", () => {
    game = createHeadsUpGame();
    game.seats[1] = Seat.occupied({ id: "player3" }, 0, true);
    Game.startHand(game);

    const [, waiting] = HandHistory.captureHand(game).players;

    assert.equal(waiting?.id, "player3");
    assert.equal(waiting?.starting_stack, 0);
    assert.equal(waiting?.is_sitting_out, true);
  });
});
