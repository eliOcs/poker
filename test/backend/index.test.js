import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { reservePort } from "../reserve-port.js";
import { createTempDataDir } from "./temp-data-dir.js";

const INDEX_PATH = new URL("../../src/backend/index.js", import.meta.url)
  .pathname;

/**
 * @param {string} url
 * @returns {Promise<Response>}
 */
async function fetchOnceListening(url) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      return await fetch(url);
    } catch {
      await delay(50);
    }
  }
  throw new Error(`nothing answered ${url}`);
}

describe("server process", () => {
  /** @type {string} */
  let dataDir;

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("serves on the configured port and exits cleanly on SIGTERM", async () => {
    dataDir = await createTempDataDir();
    const port = await reservePort("SERVER_PROCESS_TEST_PORT");
    const server = spawn(process.execPath, [INDEX_PATH], {
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        DATA_DIR: dataDir,
        EMAIL_SINK_DIR: dataDir,
        LOG_LEVEL: "error",
      },
      stdio: "ignore",
    });

    const up = await fetchOnceListening(`http://127.0.0.1:${port}/up`);
    server.kill("SIGTERM");
    const [code] = await once(server, "exit");

    assert.equal(up.status, 200);
    assert.equal(code, 0);
  });

  it("refuses to start with an RNG_SEED that is not a whole number", async () => {
    dataDir = await createTempDataDir();
    const server = spawn(process.execPath, [INDEX_PATH], {
      env: { ...process.env, DATA_DIR: dataDir, RNG_SEED: "12a" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let errors = "";
    server.stderr.on("data", (chunk) => (errors += chunk));

    const [code] = await once(server, "close");

    assert.equal(code, 1);
    assert.match(errors, /RNG_SEED must be a whole number, got 12a/);
  });
});
