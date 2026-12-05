import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as Game from "../../../../src/backend/poker/game.js";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";
import { openTurn } from "../../../../src/backend/poker/game-flow.js";
import { processPokerAction } from "../../../../src/backend/websocket-handler.js";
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

    processPokerAction(game, acting.player, "allIn", {});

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
