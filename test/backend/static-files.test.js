import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  ASSET_VERSION,
  findStaticFile,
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
    respondWithFile(req, res, filePath, "no-cache");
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
      respondWithFile(req, res, filePath, "no-cache").then(resolve, reject);
    });
  });

  http.get({ port, host: "127.0.0.1" }).on("error", () => {});

  await served;
  await assertClosedSoon(filePath);
});

test("finds browser modules from the frontend, shared code and Lit", () => {
  assert.equal(getFilePath("/src/frontend/app.js"), "src/frontend/app.js");
  assert.equal(getFilePath("/src/shared/routes.js"), "src/shared/routes.js");
  assert.equal(
    getFilePath("/node_modules/lit/index.js"),
    "node_modules/lit/index.js",
  );
  assert.equal(getFilePath("/nothing-here.js"), undefined);
  assert.equal(getFilePath("/index.html"), undefined);
});

test("lets browsers keep the current version's files for a week", () => {
  assert.deepEqual(findStaticFile(`/v/${ASSET_VERSION}/src/frontend/app.js`), {
    filePath: "src/frontend/app.js",
    cacheControl: "public, max-age=604800, immutable",
  });
});

test("serves an older version's URL the current file, not to be kept", () => {
  assert.deepEqual(findStaticFile("/v/previous/app.css"), {
    filePath: "src/frontend/app.css",
    cacheControl: "no-cache",
  });
});

test("lets browsers keep unversioned files for a day", () => {
  assert.deepEqual(findStaticFile("/favicon.ico"), {
    filePath: "src/frontend/favicon.ico",
    cacheControl: "public, max-age=86400",
  });
  assert.equal(
    findStaticFile(`/v/${ASSET_VERSION}/nothing-here.js`),
    undefined,
  );
});

/**
 * @param {import('node:test').TestContext} t
 * @param {string} filePath
 * @param {Record<string, string>} [headers]
 */
async function fetchFile(t, filePath, headers = {}) {
  const { port } = await startServer(t, (req, res) => {
    void respondWithFile(req, res, filePath, "no-cache");
  });
  return new Promise((resolve, reject) => {
    http
      .get({ port, host: "127.0.0.1", headers }, (response) => {
        response.resume();
        response.on("end", () => resolve(response));
      })
      .on("error", reject);
  });
}

test("answers 304 when the browser already has the file", async (t) => {
  const first = await fetchFile(t, "src/frontend/app.css");

  const second = await fetchFile(t, "src/frontend/app.css", {
    "if-none-match": String(first.headers.etag),
  });

  assert.equal(second.statusCode, 304);
});

test("compresses text files and icons for browsers that accept gzip", async (t) => {
  for (const file of ["src/frontend/app.css", "src/frontend/favicon.ico"]) {
    const response = await fetchFile(t, file, {
      "accept-encoding": "gzip, br",
    });

    assert.equal(response.headers["content-encoding"], "gzip", file);
  }
});

test("sends already compressed formats as they are", async (t) => {
  for (const file of [
    "src/frontend/fonts/press-start-2p.woff2",
    "src/frontend/icon-192.png",
    "src/frontend/logo.webp",
  ]) {
    const response = await fetchFile(t, file, {
      "accept-encoding": "gzip, br",
    });

    assert.equal(response.headers["content-encoding"], undefined, file);
  }
});

test("logs a file that fails while it streams", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const dir = await mkdtemp(join(tmpdir(), "static-files-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await fetchFile(t, dir).catch(() => {});
  for (let i = 0; i < 100 && warnings.mock.callCount() === 0; i += 1) {
    await delay(10);
  }

  assert.match(
    String(warnings.mock.calls[0]?.arguments[0]),
    /static_file_failed/,
  );
});
