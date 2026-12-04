import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import {
  createMttContext,
  createUser,
  entrantView,
} from "./mtt-test-context.js";

describe("mtt registration", () => {
  const ctx = createMttContext();
  beforeEach(() => ctx.setup());
  afterEach(() => ctx.teardown());

  function createTournament() {
    return ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
    });
  }

  it("refuses a buy-in the lobby does not offer", () => {
    assert.throws(
      () =>
        ctx.manager.createTournament({
          owner: createUser("owner"),
          buyIn: 123,
          tableSize: 6,
        }),
      /invalid tournament buy-in/,
    );
  });

  it("lists entrants with the avatar they chose", () => {
    const tournamentId = createTournament();
    const user = createUser("p2");
    user.settings = { ...user.settings, avatar: DEFAULT_AVATAR };

    ctx.manager.registerPlayer(tournamentId, user);

    assert.equal(
      typeof entrantView(ctx.manager, tournamentId, "p2").avatarRevision,
      "string",
    );
  });

  it("keeps listing an entrant who never chose a name without one", () => {
    const tournamentId = createTournament();
    const user = createUser("p2");
    delete user.name;
    ctx.manager.registerPlayer(tournamentId, user);
    ctx.manager.startTournament(tournamentId, "owner");
    const tournament = ctx.manager.getTournament(tournamentId);
    const table = ctx.games.get(tournament?.tables[0]?.tableId ?? "");
    assert.ok(table);

    ctx.manager.handleHandFinalized(table);

    assert.equal(entrantView(ctx.manager, tournamentId, "p2").name, undefined);
  });

  it("names a tournament renamed to nothing after its kind", () => {
    const tournamentId = createTournament();

    const view = ctx.manager.renameTournament(tournamentId, "   ", "owner");

    assert.equal(view.name, "Multi-Table Tournament");
  });
});
