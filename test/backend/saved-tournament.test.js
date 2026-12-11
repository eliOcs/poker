import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Store from "../../src/backend/store.js";
import { getAvatarRevision } from "../../src/backend/avatar.js";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import { createMttContext, createUser } from "./mtt-test-context.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";

describe("saved tournament", () => {
  const ctx = createMttContext();
  /** @type {string} */
  let dataDir;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    ctx.setup();
  });

  afterEach(async () => {
    ctx.teardown();
    restoreDataDir();
    await rm(dataDir, { recursive: true, force: true });
  });

  function createTournament() {
    return ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
      speed: "turbo",
      maxRebuys: 0,
      entryPeriodLevels: 2,
    });
  }

  /** @param {string} tournamentId */
  function lobby(tournamentId) {
    return ctx.manager.findTournamentView(tournamentId, "owner");
  }

  it("brings back a tournament in registration after a restart as each change left it", () => {
    const tournamentId = createTournament();
    /** @type {Array<() => unknown>} */
    const changes = [
      () => {},
      () => ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob")),
      () => ctx.manager.renameTournament(tournamentId, "Friday", "owner"),
      () => ctx.manager.unregisterPlayer(tournamentId, "p2", "p2"),
    ];

    for (const change of changes) {
      change();
      const before = lobby(tournamentId);
      ctx.restart();
      assert.deepEqual(lobby(tournamentId), before);
    }
  });

  it("leaves a tournament in registration in its save at startup until it is asked for", () => {
    const tournamentId = createTournament();
    ctx.restart();
    const oneHourMs = 60 * 60 * 1000;

    ctx.manager.evictInactiveTournaments(new Map(), 0);

    assert.deepEqual(
      ctx.manager.evictInactiveTournaments(new Map(), oneHourMs),
      [],
    );
    assert.equal(lobby(tournamentId)?.status, "registration");
  });

  it("takes registrations and starts a tournament brought back from its save", () => {
    const tournamentId = createTournament();
    ctx.restart();

    ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
    ctx.manager.startTournament(tournamentId, "owner");

    assert.equal(lobby(tournamentId)?.status, "running");
    assert.equal(lobby(tournamentId)?.tables.length, 1);
  });

  it("brings back a tournament in registration saved before saves held tables", async () => {
    const tournamentId = createTournament();
    const before = lobby(tournamentId);
    const path = join(dataDir, `${tournamentId}.mtt.json`);
    const save = JSON.parse(await readFile(path, "utf8"));
    delete save.games;
    await writeFile(path, JSON.stringify(save));

    ctx.restart();

    assert.deepEqual(lobby(tournamentId), before);
  });

  it("shows its players with the names and avatars they have now", () => {
    const tournamentId = createTournament();
    ctx.manager.registerPlayer(tournamentId, {
      ...createUser("p2", "Bob"),
      settings: { volume: 0.75, vibration: true, avatar: DEFAULT_AVATAR },
    });
    Store.saveUser(createUser("owner", "Olivia"));
    Store.saveUser(createUser("p2", "Robert"));

    ctx.restart();

    const view = lobby(tournamentId);
    assert.equal(view?.owner.name, "Olivia");
    assert.deepEqual(
      view?.entrants.map(({ name, avatarRevision }) => ({
        name,
        avatarRevision,
      })),
      [
        { name: "Olivia", avatarRevision: undefined },
        { name: "Robert", avatarRevision: undefined },
      ],
    );
  });

  it("shows a player's new avatar", () => {
    const tournamentId = createTournament();
    Store.saveUser({
      ...createUser("owner", "Owner"),
      settings: { volume: 0.75, vibration: true, avatar: DEFAULT_AVATAR },
    });

    ctx.restart();

    assert.equal(
      lobby(tournamentId)?.entrants[0]?.avatarRevision,
      getAvatarRevision(DEFAULT_AVATAR),
    );
  });

  for (const [problem, save] of [
    ["from another version", { version: 2, tournament: {} }],
    ["for another tournament", { version: 1, tournament: { id: "other" } }],
    [
      "that does not fit",
      { version: 1, tournament: { id: "broken", status: "running" } },
    ],
  ]) {
    it(`logs a save ${problem} and keeps the tournament closed`, async (t) => {
      const errors = t.mock.method(console, "error", () => {});
      await writeFile(join(dataDir, "broken.mtt.json"), JSON.stringify(save));

      assert.equal(lobby("broken"), undefined);
      assert.match(
        String(errors.mock.calls[0]?.arguments[0]),
        /saved tournament refused/,
      );
    });
  }

  it("logs a save it could not write and keeps the tournament open", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const dir = await mkdtemp(join(tmpdir(), "mtt-save-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, "file"), "");
    process.env.DATA_DIR = join(dir, "file", "data");

    const tournamentId = createTournament();

    assert.equal(lobby(tournamentId)?.status, "registration");
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /tournament save failed/,
    );
  });
});
