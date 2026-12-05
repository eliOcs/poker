import { describe, it } from "node:test";
import assert from "node:assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import { runClock, seatView, spectatorView } from "./test-helpers.js";

/**
 * A Sit & Go with players in the given seats and the button on seat 0.
 * @param {number[]} seats
 */
function sitAndGo(seats) {
  const game = Game.createTournament({ seats: 6 });
  for (const seat of seats) {
    Actions.sit(game, { seat, player: { id: `player${seat}` } });
  }
  game.button = 0;
  return game;
}

/**
 * @param {import('../../../src/backend/poker/game.js').Game} game
 * @param {number[]} seats
 */
function stacks(game, seats) {
  return seats.map((seat) => seatView(game, seat).stack);
}

/**
 * @param {import('../../../src/backend/poker/game.js').Game} game
 * @param {number} seat
 * @param {["call"] | ["fold"] | ["bet", import('../../../src/backend/poker/types.js').Cents]} play
 */
function act(game, seat, ...play) {
  assert.equal(spectatorView(game).hand.actingSeat, seat);
  if (play[0] === "bet") Actions.bet(game, { seat, amount: play[1] });
  else Actions[play[0]](game, { seat });
  Game.processGameFlow(game);
}

describe("a tournament player sitting out", () => {
  it("lets the big blind take the blinds when everyone at the table sits out", () => {
    const game = sitAndGo([0, 1, 2]);
    for (const seat of [0, 1, 2]) Actions.sitOut(game, { seat });
    const [button, small, big] = stacks(game, [0, 1, 2]);
    const { blinds } = spectatorView(game);

    Game.startHand(game);

    assert.deepEqual(stacks(game, [0, 1, 2]), [
      button,
      small - blinds.small,
      big + blinds.small,
    ]);
  });

  it("goes to showdown when all-in from the big blind against a player who calls", (t) => {
    const game = sitAndGo([0, 1]);
    const { blinds } = spectatorView(game);
    game.seats[1].stack = blinds.big - 1;
    Actions.sitOut(game, { seat: 1 });

    Game.startHand(game);
    act(game, 0, "call");
    runClock(t, game, 10);

    assert.equal(typeof spectatorView(game).winnerMessage?.handRank, "string");
  });

  it("shows their cards at showdown and records them", (t) => {
    const game = sitAndGo([0, 1]);
    const { blinds } = spectatorView(game);
    game.seats[1].stack = blinds.big - 1;
    Actions.sitOut(game, { seat: 1 });

    Game.startHand(game);
    const dealt = seatView(game, 1);
    assert.ok(dealt && !dealt.empty);
    act(game, 0, "call");
    /** @type {ReturnType<typeof spectatorView>["seats"][number] | undefined} */
    let shownAfterHand;
    const messages = runClock(t, game, 30, () => {
      const view = spectatorView(game);
      if (view.hand.phase === "waiting") shownAfterHand ??= view.seats[1];
    });

    assert.ok(shownAfterHand && !shownAfterHand.empty);
    assert.deepEqual(shownAfterHand.cards, dealt.cards);
    const ended = messages.find((message) => message.type === "handEnded");
    assert.ok(ended?.type === "handEnded");
    assert.deepEqual(
      ended.historyHand.rounds
        .flatMap((round) => round.actions)
        .filter((action) => action.action === "Shows Cards")
        .map((action) => action.player_id)
        .sort(),
      ["player0", "player1"],
    );
  });

  it("keeps playing the hand they were dealt into when they sit back in", () => {
    const game = sitAndGo([0, 1]);
    Actions.sitOut(game, { seat: 1 });
    Game.startHand(game);
    const [button, big] = stacks(game, [0, 1]);
    const { blinds } = spectatorView(game);

    Actions.sitIn(game, { seat: 1 });
    act(game, 0, "fold");

    assert.deepEqual(stacks(game, [0, 1]), [
      button,
      big + blinds.small + blinds.big,
    ]);
  });

  it("can sit back in while all in from the big blind", () => {
    const game = sitAndGo([0, 1]);
    const { blinds } = spectatorView(game);
    game.seats[1].stack = blinds.big - 1;
    Actions.sitOut(game, { seat: 1 });
    Game.startHand(game);
    assert.ok(
      seatView(game, 1).actions.some((action) => action.action === "sitIn"),
    );

    Actions.sitIn(game, { seat: 1 });

    assert.equal(seatView(game, 1).sittingOut, false);
    assert.equal(seatView(game, 1).folded, false);
  });

  it("sits back in between hands without posting a missed big blind", (t) => {
    const game = sitAndGo([0, 1, 2]);
    Actions.sitOut(game, { seat: 0 });
    Game.startHand(game);
    Game.processGameFlow(game);
    act(game, 1, "fold");

    /** @type {{ before: number, after: number } | undefined} */
    let stacksAroundSitIn;
    runClock(t, game, 30, () => {
      if (stacksAroundSitIn || spectatorView(game).hand.phase !== "waiting") {
        return;
      }
      const before = seatView(game, 0).stack;
      Actions.sitIn(game, { seat: 0 });
      stacksAroundSitIn = { before, after: seatView(game, 0).stack };
    });

    assert.ok(stacksAroundSitIn);
    assert.equal(stacksAroundSitIn.after, stacksAroundSitIn.before);
  });

  it("checks when checking is free and folds facing a bet", (t) => {
    const game = sitAndGo([0, 1, 2]);
    Actions.sitOut(game, { seat: 2 });

    Game.startHand(game);
    act(game, 0, "call");
    act(game, 1, "call");

    assert.equal(seatView(game, 2).lastAction, "check");
    runClock(t, game, 2);
    assert.equal(spectatorView(game).hand.phase, "flop");
    act(game, 1, "bet", spectatorView(game).blinds.big);

    assert.equal(seatView(game, 2).folded, true);
  });
});
