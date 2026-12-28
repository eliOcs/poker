import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { serveDecisions } from "../../../src/backend/deepcfr/serve-decisions.js";
import { writeSyntheticDcp } from "./fixtures.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-serve-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const blueprintPath = path.join(dir, "blueprint.dcp");
writeSyntheticDcp(blueprintPath, { iteration: 7 });

const OPENING_REQUEST = {
  id: 4,
  button: 0,
  stacks: [10000, 10000, 10000, 10000, 10000, 10000],
  seat: 3,
  hole: ["As", "Kd"],
  board: [],
  actions: [],
};

/** @param {string[]} argv */
function serve(argv) {
  const input = new PassThrough();
  const output = new PassThrough({ encoding: "utf8" });
  const log = new PassThrough({ encoding: "utf8" });
  serveDecisions(argv, { input, output, log });
  /** @returns {Promise<unknown>} */
  const nextAnswer = async () => {
    const [chunk] = await once(output, "data");
    return JSON.parse(chunk);
  };
  return { input, log, nextAnswer };
}

describe("bot engine decision server", () => {
  it("announces it is ready once the blueprint loads", async () => {
    const { log, nextAnswer } = serve(["serve", "--blueprint", blueprintPath]);

    assert.deepEqual(await nextAnswer(), { ready: true, infosets: 7 });
    assert.match(log.read(), /loaded .*blueprint\.dcp \(iter=7\)/);
  });

  it("answers each request line with a strategy and skips blank lines", async () => {
    const { input, nextAnswer } = serve([
      "serve",
      "--blueprint",
      blueprintPath,
    ]);
    await nextAnswer();

    input.write(`\n   \n${JSON.stringify(OPENING_REQUEST)}\n`);
    const answer = await nextAnswer();

    assert.partialDeepStrictEqual(answer, { id: 4, source: "blueprint" });
    assert.ok(
      typeof answer === "object" &&
        answer !== null &&
        "strategy" in answer &&
        Array.isArray(answer.strategy) &&
        answer.strategy.length > 0,
    );
  });

  for (const [what, line, expected] of /** @type {const} */ ([
    [
      "an invalid request with its id",
      { ...OPENING_REQUEST, seat: 9 },
      { id: 4, error: "seat out of range: 9" },
    ],
    [
      "a request without a usable id",
      { ...OPENING_REQUEST, id: "4" },
      { error: "id must be a safe integer" },
    ],
    [
      "a request that is not an object",
      [],
      { error: "request must be a JSON object" },
    ],
    [
      "prize money when the blueprint only learned cash games",
      {
        ...OPENING_REQUEST,
        tournament: { prizes: [0.5, 0.3, 0.2], others: [] },
      },
      { id: 4, error: "the blueprint does not play for prizes" },
    ],
    [
      "nine seats when the blueprint only learned six",
      { ...OPENING_REQUEST, stacks: Array.from({ length: 9 }, () => 10000) },
      { id: 4, error: "the blueprint plays at most 6 seats" },
    ],
  ])) {
    it(`reports an error for ${what}`, async () => {
      const { input, nextAnswer } = serve([
        "serve",
        "--blueprint",
        blueprintPath,
      ]);
      await nextAnswer();

      input.write(`${JSON.stringify(line)}\n`);

      assert.deepEqual(await nextAnswer(), expected);
    });
  }

  it("reports an error for a line that is not JSON", async () => {
    const { input, nextAnswer } = serve([
      "serve",
      "--blueprint",
      blueprintPath,
    ]);
    await nextAnswer();

    input.write("{not json\n");

    const answer = await nextAnswer();

    assert.ok(
      typeof answer === "object" &&
        answer !== null &&
        "error" in answer &&
        typeof answer.error === "string",
    );
    assert.match(answer.error, /JSON/);
  });

  for (const [what, argv, error] of /** @type {const} */ ([
    [
      "without the serve subcommand",
      ["run"],
      /Expected 'serve' subcommand, got run/,
    ],
    ["without a blueprint", ["serve"], /Missing required --blueprint/],
    [
      "without a path after --blueprint",
      ["serve", "--blueprint"],
      /Missing path after --blueprint/,
    ],
  ])) {
    it(`refuses to start ${what}`, () => {
      assert.throws(() => serve([...argv]), error);
    });
  }
});
