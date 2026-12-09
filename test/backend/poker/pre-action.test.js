import { describe, it, beforeEach } from "node:test";
import assert from "node:assert";
import {
  clearPreAction,
  resolvePreAction,
  invalidateCallPreActions,
} from "../../../src/backend/poker/pre-action.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import { openTurn } from "../../../src/backend/poker/game-flow.js";
import {
  createGameWithPlayers,
  seatView,
  setupPreflop,
  spectatorView,
} from "./test-helpers.js";

describe("pre-action", () => {
  describe("offering", () => {
    /** @param {import('../../../src/backend/poker/game.js').Game} game @param {number} seatIndex */
    const offered = (game, seatIndex) =>
      seatView(game, seatIndex).actions.find(
        (action) => action.action === "preAction",
      );

    it("offers waiting players a pre-action priced at what calling costs now", () => {
      const game = createGameWithPlayers();
      setupPreflop(game);
      openTurn(game);

      assert.deepStrictEqual(
        [0, 2, 4].map((seatIndex) => offered(game, seatIndex)),
        [
          undefined,
          { action: "preAction", callAmount: 25 },
          { action: "preAction", callAmount: 0 },
        ],
      );
    });

    it("offers none to a player out of the hand", () => {
      const game = createGameWithPlayers();
      setupPreflop(game);
      const seat = game.seats[2];
      assert.ok(seat && !seat.empty);
      seat.betting = "folded";

      assert.strictEqual(offered(game, 2), undefined);
    });
  });

  describe("acting on a pre-action", () => {
    it("leaves a player to act when their call pre-action no longer matches what they owe", () => {
      const game = createGameWithPlayers();
      setupPreflop(game);
      const acting = spectatorView(game).hand.actingSeat;
      const seat = game.seats[acting];
      assert.ok(seat && !seat.empty);
      seat.preAction = { type: "callAmount", amount: 999 };

      openTurn(game);

      assert.strictEqual(spectatorView(game).hand.actingSeat, acting);
      assert.strictEqual(seatView(game, acting).preAction, undefined);
    });
  });

  describe("clearPreAction", () => {
    it("clears pre-action from seat", () => {
      const seat = Seat.occupied({ id: "p1" }, 1000);
      seat.preAction = { type: "checkFold" };
      clearPreAction(seat);
      assert.strictEqual(seat.preAction, undefined);
    });
  });

  describe("resolvePreAction", () => {
    /** @type {import('../../../src/backend/poker/game.js').Game} */
    let game;

    beforeEach(() => {
      game = createGameWithPlayers();
      game.hand.phase = "flop";
      game.hand.turn = { seat: 0, open: true };
    });

    describe("checkFold", () => {
      const preAction = { type: "checkFold" };

      it("resolves to check when no bet to call", () => {
        game.hand.currentBet = 0;
        game.seats[0].bet = 0;
        const result = resolvePreAction(preAction, game, 0);
        assert.deepStrictEqual(result, {
          action: "check",
          args: { seat: 0 },
        });
      });

      it("resolves to fold when there is a bet", () => {
        game.hand.currentBet = 200;
        game.seats[0].bet = 0;
        const result = resolvePreAction(preAction, game, 0);
        assert.deepStrictEqual(result, {
          action: "fold",
          args: { seat: 0 },
        });
      });

      it("resolves to check when bet matches current bet", () => {
        game.hand.currentBet = 100;
        game.seats[0].bet = 100;
        const result = resolvePreAction(preAction, game, 0);
        assert.deepStrictEqual(result, {
          action: "check",
          args: { seat: 0 },
        });
      });
    });

    describe("callAmount", () => {
      it("resolves to call when amount matches toCall", () => {
        game.hand.currentBet = 200;
        game.seats[0].bet = 0;
        game.seats[0].stack = 1000;
        const preAction = { type: "callAmount", amount: 200 };
        const result = resolvePreAction(preAction, game, 0);
        assert.deepStrictEqual(result, {
          action: "call",
          args: { seat: 0 },
        });
      });

      it("resolves to allIn when short-stacked", () => {
        game.hand.currentBet = 200;
        game.seats[0].bet = 0;
        game.seats[0].stack = 100;
        const preAction = { type: "callAmount", amount: 100 };
        const result = resolvePreAction(preAction, game, 0);
        assert.deepStrictEqual(result, {
          action: "allIn",
          args: { seat: 0 },
        });
      });

      it("returns undefined when amount does not match toCall", () => {
        game.hand.currentBet = 400;
        game.seats[0].bet = 0;
        game.seats[0].stack = 1000;
        const preAction = { type: "callAmount", amount: 200 };
        const result = resolvePreAction(preAction, game, 0);
        assert.strictEqual(result, undefined);
      });

      it("returns undefined when no bet to call but amount set", () => {
        game.hand.currentBet = 0;
        game.seats[0].bet = 0;
        game.seats[0].stack = 1000;
        const preAction = { type: "callAmount", amount: 200 };
        const result = resolvePreAction(preAction, game, 0);
        assert.strictEqual(result, undefined);
      });
    });
  });

  describe("invalidateCallPreActions", () => {
    it("clears callAmount pre-actions from all seats", () => {
      const game = createGameWithPlayers();
      game.seats[0].preAction = { type: "callAmount", amount: 100 };
      game.seats[2].preAction = { type: "checkFold" };
      game.seats[4].preAction = { type: "callAmount", amount: 200 };

      invalidateCallPreActions(game);

      assert.strictEqual(seatView(game, 0).preAction, undefined);
      assert.deepStrictEqual(seatView(game, 2).preAction, {
        type: "checkFold",
      });
      assert.strictEqual(seatView(game, 4).preAction, undefined);
    });

    it("does not affect empty seats", () => {
      const game = createGameWithPlayers();
      // seats 1, 3, 5 are empty
      invalidateCallPreActions(game);
      assert.ok(seatView(game, 1).empty);
    });
  });

  describe("resetForNewHand clears preAction", () => {
    it("clears preAction when resetting for new hand", () => {
      const seat = Seat.occupied({ id: "p1" }, 1000);
      seat.preAction = { type: "checkFold" };
      Seat.resetForNewHand(seat);
      assert.strictEqual(seat.preAction, undefined);
    });
  });
});
