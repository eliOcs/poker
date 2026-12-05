import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSyntheticDcp } from "./fixtures.js";

const SERVE_PATH = new URL(
  "../../../src/backend/deepcfr/serve.js",
  import.meta.url,
).pathname;

const dir = mkdtempSync(join(tmpdir(), "deepcfr-serve-process-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const blueprintPath = join(dir, "blueprint.dcp");
writeSyntheticDcp(blueprintPath, { iteration: 3 });

describe("bot engine process", () => {
  it("answers over its standard streams and exits when its input ends", async () => {
    const engine = spawn(
      process.execPath,
      [SERVE_PATH, "serve", "--blueprint", blueprintPath],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    engine.stdout.setEncoding("utf8");
    engine.stderr.setEncoding("utf8");
    let output = "";
    let log = "";
    engine.stdout.on("data", (chunk) => (output += chunk));
    engine.stderr.on("data", (chunk) => (log += chunk));

    engine.stdin.end("not json\n");
    const [code] = await once(engine, "close");

    assert.equal(code, 0);
    const [ready, answer] = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(ready, { ready: true, infosets: 3 });
    assert.match(answer.error, /JSON/);
    assert.match(log, /loaded .*blueprint\.dcp \(iter=3\)/);
  });
});
