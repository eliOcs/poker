import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  getFilePath,
  respondWithFile,
} from "../../src/backend/static-files.js";

test("serves the application stylesheet and nested CSS assets", () => {
  assert.equal(getFilePath("/app.css"), "src/frontend/app.css");
  assert.equal(
    getFilePath("/styles/controls.css"),
    "src/frontend/styles/controls.css",
  );
});

/**
 * @param {string} filePath
 * @returns {number} how many of this process's descriptors refer to the file
 */
function openDescriptorsOf(filePath) {
  const { dev, ino } = fs.statSync(filePath);
  return fs
    .readdirSync("/dev/fd")
    .map(Number)
    .filter((fd) => {
      try {
        const stat = fs.fstatSync(fd);
        return stat.dev === dev && stat.ino === ino;
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code === "EBADF") {
          return false;
        }
        throw error;
      }
    }).length;
}

/**
 * @param {string} filePath
 */
async function assertClosedSoon(filePath) {
  for (let i = 0; i < 100 && openDescriptorsOf(filePath) > 0; i += 1) {
    await delay(10);
  }
  assert.equal(openDescriptorsOf(filePath), 0);
}

/**
 * @param {import('node:test').TestContext} t
 * @param {number} size
 * @returns {Promise<string>}
 */
async function temporaryFile(t, size) {
  const dir = await mkdtemp(join(tmpdir(), "static-files-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, "file.bin");
  await writeFile(filePath, Buffer.alloc(size));
  return filePath;
}

/**
 * @param {import('node:test').TestContext} t
 * @param {http.RequestListener} [listener]
 * @returns {Promise<{ server: http.Server, port: number }>}
 */
async function startServer(t, listener) {
  const server = http.createServer(listener);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = /** @type {import('node:net').AddressInfo} */ (
    server.address()
  );
  return { server, port };
}

test("closes the file when the client leaves mid-download", async (t) => {
  const filePath = await temporaryFile(t, 32 * 1024 * 1024);
  const { port } = await startServer(t, (req, res) => {
    respondWithFile(req, res, filePath, { noCache: true });
  });

  await new Promise((resolve, reject) => {
    const request = http.get({ port, host: "127.0.0.1" }, (response) => {
      response.once("data", () => {
        request.destroy();
        resolve(undefined);
      });
    });
    request.on("error", (error) => {
      if (!request.destroyed) reject(error);
    });
  });

  await assertClosedSoon(filePath);
});

test("leaves no file open for a client that left before it was ready", async (t) => {
  const filePath = await temporaryFile(t, 1024);
  const { server, port } = await startServer(t);
  const served = new Promise((resolve, reject) => {
    server.once("request", (req, res) => {
      res.destroy();
      respondWithFile(req, res, filePath).then(resolve, reject);
    });
  });

  http.get({ port, host: "127.0.0.1" }).on("error", () => {});

  await served;
  await assertClosedSoon(filePath);
});
