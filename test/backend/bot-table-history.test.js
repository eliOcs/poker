import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { rm } from "node:fs/promises";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import * as Store from "../../src/backend/store.js";
import { computeRankings } from "../../src/backend/poker/ranking.js";
import { recoverGameFromHistory } from "../../src/backend/poker/recovery.js";
import { finalizePendingHandHistory } from "../../src/backend/poker/game-hand-lifecycle.js";
import { processPokerAction } from "../../src/backend/websocket-handler.js";
import { openTurn } from "../../src/backend/poker/game-flow.js";
import { getPlayerProfile } from "../../src/backend/player-profile.js";
import { createBotRoutes } from "../../src/backend/bot-routes.js";
import {
  createBotTable,
  isBotTableLearner,
} from "../../src/backend/bot-table.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import {
  faceUpCards,
  offersShowOrMuck,
  seatView,
  spectatorView,
  ticksUntilNextHandIsDue,
} from "./poker/test-helpers.js";

const LEARNER = { id: "learner1", name: "Alex" };

/**
 * @param {import('../../src/backend/poker/game.js').Game} game
 * @param {string} action
 * @param {Record<string, unknown>} [args]
 */
function act(game, action, args = {}) {
  openTurn(game);
  const seat = spectatorView(game).hand.actingSeat;
  const player = /** @type {any} */ (game.seats[seat]).player;
  processPokerAction(game, player, action, { seat, ...args });
}

/**
 * A hand at a table with the button on the learner: the learner raises and
 * the blinds fold, so the learner wins both blinds.
 * @param {import('../../src/backend/poker/game.js').Game} game
 */
function playStealHand(game) {
  delete game.countdown;
  game.button = 0;
  PokerGame.startHand(game);
  for (let i = 0; i < 3; i += 1) act(game, "fold");
  act(game, "raise", { amount: 250 });
  act(game, "fold");
  act(game, "fold");
}

/** @param {import('../../src/backend/poker/game.js').Game} game */
function foldAroundToBigBlind(game) {
  for (let i = 0; i < 5; i += 1) act(game, "fold");
}

/** @param {import('../../src/backend/poker/game.js').Game} game */
function netResults(game) {
  return computeRankings(game).map(({ playerId, netWinnings }) => ({
    playerId,
    netWinnings,
  }));
}

describe("bot table history", () => {
  /** @type {string} */
  let dataDir;
  /** @type {import('../../src/backend/poker/game.js').Game[]} */
  let games;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    Store._reset();
    Store.initialize();
    games = [];
  });

  afterEach(async () => {
    for (const game of games) {
      PokerGame.stopGameTick(game);
      HandHistory.clearRecorder(game.id);
    }
    HandHistory.clearCache();
    Store.close();
    await rm(dataDir, { recursive: true, force: true });
    restoreDataDir();
  });

  it("tracks session rankings as variable stacks carry over between hands", () => {
    const game = createBotTable(LEARNER);
    games.push(game);

    playStealHand(game);

    assert.deepStrictEqual(
      spectatorView(game).seats.map((seat) => !seat.empty && seat.stack),
      [10150, 9950, 9900, 10000, 10000, 10000],
    );
    const [first, second, third] = netResults(game);
    assert.deepStrictEqual(first, { playerId: LEARNER.id, netWinnings: 150 });
    assert.deepStrictEqual(
      [second?.netWinnings, third?.netWinnings],
      [0, 0],
      "the folded seats lose nothing",
    );
    assert.strictEqual(
      netResults(game).reduce((sum, r) => sum + r.netWinnings, 0),
      0,
    );
  });

  it("rebuilds a bot table with its learner, bots, variable stacks and results", async () => {
    const game = createBotTable(LEARNER);
    games.push(game);
    playStealHand(game);
    const { historyHand } = finalizePendingHandHistory(game);
    await HandHistory.persistHand(game.id, historyHand);

    const recovered = await recoverGameFromHistory(game.id);

    assert.ok(recovered);
    games.push(recovered);
    assert.strictEqual(recovered.kind, "bots");
    assert.strictEqual(recovered.handNumber, 1);
    assert.strictEqual(ticksUntilNextHandIsDue(recovered), 5);
    assert.deepStrictEqual(
      recovered.seats.map((seat) => !seat.empty && seat.player),
      game.seats.map((seat) => !seat.empty && seat.player),
    );
    assert.ok(isBotTableLearner(recovered, LEARNER.id));
    assert.deepStrictEqual(
      recovered.seats.map((seat) => !seat.empty && seat.disconnected),
      [true, false, false, false, false, false],
    );
    assert.deepStrictEqual(
      spectatorView(recovered).seats.map((seat) => !seat.empty && seat.stack),
      [10150, 9950, 9900, 10000, 10000, 10000],
    );
    assert.deepStrictEqual(netResults(recovered), netResults(game));
    assert.ok(computeRankings(recovered).every((r) => r.handsPlayed === 1));
  });

  it("rebuilds a bot table whose learner has no name", async () => {
    const game = createBotTable({ id: "learner2" });
    games.push(game);
    playStealHand(game);
    const { historyHand } = finalizePendingHandHistory(game);
    await HandHistory.persistHand(game.id, historyHand);

    const recovered = await recoverGameFromHistory(game.id);

    assert.ok(recovered);
    games.push(recovered);
    assert.equal(seatView(recovered, 0).player?.id, "learner2");
    assert.equal(seatView(recovered, 0).player?.name, undefined);
  });

  it("tops up a stack the last hand left short when it rebuilds a bot table", async () => {
    const game = createBotTable(LEARNER);
    games.push(game);
    const smallBlind = game.seats[1];
    assert.ok(smallBlind && !smallBlind.empty);
    smallBlind.stack = 1550;
    smallBlind.totalBuyIn = 1550;
    playStealHand(game);
    const { historyHand } = finalizePendingHandHistory(game);
    await HandHistory.persistHand(game.id, historyHand);

    const recovered = await recoverGameFromHistory(game.id);

    assert.ok(recovered);
    games.push(recovered);
    assert.deepStrictEqual(
      spectatorView(recovered).seats.map((seat) => !seat.empty && seat.stack),
      [10150, 10000, 9900, 10000, 10000, 10000],
    );
    assert.deepStrictEqual(netResults(recovered), netResults(game));
  });

  it("shows the uncontested winner's cards instead of offering the muck", () => {
    const game = createBotTable(LEARNER);
    games.push(game);
    delete game.countdown;
    game.button = 0;
    PokerGame.startHand(game);
    const bigBlind = seatView(game, 2);
    assert.ok(!bigBlind.empty);

    foldAroundToBigBlind(game);

    assert.deepStrictEqual(faceUpCards(game, 2), bigBlind.cards);
    assert.strictEqual(offersShowOrMuck(game, 2), false);
    const { historyHand } = finalizePendingHandHistory(game);
    const lastAction = historyHand.rounds
      .flatMap((round) => round.actions)
      .findLast((action) => action.player_id === bigBlind.player.id);
    assert.deepStrictEqual(
      lastAction && { action: lastAction.action, cards: lastAction.cards },
      { action: "Shows Cards", cards: bigBlind.cards },
    );
  });

  it("offers the learner no show-or-muck choice after folding chips in the pot", () => {
    const game = createBotTable(LEARNER);
    games.push(game);
    delete game.countdown;
    game.button = 5;
    PokerGame.startHand(game);
    act(game, "raise", { amount: 300 });
    for (let i = 0; i < 3; i += 1) act(game, "fold");

    act(game, "fold");

    const learner = seatView(game, 0);
    assert.ok(!learner.empty && learner.folded);
    assert.strictEqual(offersShowOrMuck(game, 0), false);
    assert.strictEqual(learner.cardChoice, undefined);
  });

  it("keeps bot tables off the learner's profile", async () => {
    const game = createBotTable(LEARNER);
    games.push(game);
    playStealHand(game);
    const { historyHand } = finalizePendingHandHistory(game);
    await HandHistory.persistHand(game.id, historyHand);
    Store.recordHandActivity([
      {
        playerId: LEARNER.id,
        tableId: game.id,
        lastHandNumber: 1,
        lastPlayedAt: historyHand.start_date_utc,
      },
    ]);

    const profile = await getPlayerProfile(
      new Map(),
      LEARNER.id,
      () => undefined,
    );

    assert.strictEqual(profile, undefined);
  });

  it("records the hand that just ended when the learner leaves", () => {
    /** @type {Map<string, any>} */
    const tables = new Map();
    /** @type {import('../../src/backend/poker/game.js').BroadcastMessage[]} */
    const messages = [];
    const routes = createBotRoutes(
      { [LEARNER.id]: { ...LEARNER, settings: {} } },
      tables,
      { isReady: () => true },
      (message) => {
        // Recording looks the table up, so it must still be live.
        assert.ok(tables.has(message.gameId));
        messages.push(message);
        return { recipients: 0, maxPayloadBytes: 0 };
      },
    );
    const call = (method) =>
      routes
        .find((route) => route.method === method)
        ?.handler({
          req: { headers: { cookie: `phg=${LEARNER.id}` } },
          res: { setHeader() {}, writeHead() {}, end() {} },
          log: { context: {} },
        });
    call("POST");
    const game = [...tables.values()][0];
    games.push(game);
    playStealHand(game);

    call("DELETE");

    assert.strictEqual(tables.size, 0);
    assert.deepStrictEqual(
      messages.map(
        (message) => message.type === "handEnded" && message.handNumber,
      ),
      [1],
    );
  });
});
