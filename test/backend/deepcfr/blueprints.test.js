import { it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadBlueprints } from "../../../src/backend/deepcfr/blueprints.js";
import { decideRequest } from "../../../src/backend/deepcfr/model.js";
import { writeSyntheticDcp } from "./fixtures.js";

/** @param {import("node:test").TestContext} t @param {string[]} names */
function folderWith(t, names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-blueprints-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [iteration, name] of names.entries()) {
    writeSyntheticDcp(path.join(dir, `${name}.rnad`), { iteration });
  }
  return dir;
}

it("answers each kind of table from its own blueprint in a folder", (t) => {
  const names = ["cash", "cash-short", "tournament", "tournament-short"];
  const dir = folderWith(t, names);
  const blueprintFor = loadBlueprints(dir);
  /** @type {(string | undefined)[]} */
  const used = [];

  /** @param {number} players @param {object} [tournament] */
  const decide = (players, tournament) =>
    decideRequest(
      (table) => {
        const model = blueprintFor(table);
        used.push(names[model.iteration]);
        return model;
      },
      {
        id: 1,
        button: 0,
        stacks: Array.from({ length: 6 }, (_, i) => (i < players ? 5000 : 0)),
        seat: players > 3 ? 3 : 0,
        hole: ["As", "Kd"],
        board: [],
        actions: [],
        tournament,
      },
    );
  const winnerTakesAll = { prizes: [1], others: [] };
  decide(5);
  decide(4);
  decide(5, winnerTakesAll);
  decide(4, winnerTakesAll);

  assert.deepEqual(used, names);
});

it("reads a blueprint only once its kind of table is played", (t) => {
  const blueprintFor = loadBlueprints(folderWith(t, ["cash"]));

  const cash = blueprintFor({ players: 6, isTournament: false });

  assert.equal(blueprintFor({ players: 9, isTournament: false }), cash);
  assert.throws(
    () => blueprintFor({ players: 6, isTournament: true }),
    /tournament\.rnad/,
  );
});
