import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { createTablePageRoutes } from "../../src/backend/table-page-routes.js";
import { serveRoutes } from "./serve-routes.js";

/**
 * @param {import("../../src/backend/poker/game.js").Game} game
 * @param {string[]} names
 */
function seat(game, names) {
  names.forEach((name, index) => {
    game.seats[index] = Seat.occupied({ id: name.toLowerCase(), name }, 1000);
  });
  return game;
}

describe("table page routes", () => {
  /** @type {Map<string, import("../../src/backend/poker/game.js").Game>} */
  let games;
  /** @type {Awaited<ReturnType<typeof serveRoutes>>} */
  let server;

  beforeEach(async () => {
    games = new Map();
    server = await serveRoutes(createTablePageRoutes(games));
  });

  afterEach(async () => {
    await server.close();
  });

  /**
   * @param {import("../../src/backend/poker/game.js").Game} game
   * @param {string} path
   */
  async function readPage(game, path) {
    games.set(game.id, game);
    return (await server.request(path)).text();
  }

  it("titles a cash table after its stakes and names who is playing", async () => {
    const game = seat(
      PokerGame.create({
        kind: "cash",
        seats: 6,
        blinds: { ante: 0, small: 25, big: 50 },
      }),
      ["Alice", "Bob"],
    );

    const page = await readPage(game, `/cash/${game.id}`);

    assert.match(
      page,
      /<title>\$0\.25\/\$0\.50 cash game \| Pluton Poker<\/title>/,
    );
    assert.match(
      page,
      /content="A \$0\.25\/\$0\.50 Texas Hold&#39;em cash game, 6-max\. Alice and Bob are playing, 4 seats open\. Take a seat/,
    );
  });

  it("titles a Sit & Go after its buy-in and counts who is in", async () => {
    const game = seat(
      PokerGame.createTournament({ seats: 6, buyIn: 500, speed: "turbo" }),
      ["Alice"],
    );

    const page = await readPage(game, `/sitngo/${game.id}`);

    assert.match(page, /<title>\$5 Sit &amp; Go \| Pluton Poker<\/title>/);
    assert.match(
      page,
      /content="A \$5 Texas Hold&#39;em Sit &amp; Go for 6 players, Turbo\. Alice is in, 5 seats open\./,
    );
  });

  it("titles a table it does not have, or of another kind, generically", async () => {
    const cash = PokerGame.create({ kind: "cash" });

    assert.match(
      await readPage(cash, `/sitngo/${cash.id}`),
      /<title>Sit &amp; Go \| Pluton Poker<\/title>/,
    );
    assert.match(
      await readPage(cash, "/cash/nothing"),
      /<title>Cash game \| Pluton Poker<\/title>/,
    );
  });
});
