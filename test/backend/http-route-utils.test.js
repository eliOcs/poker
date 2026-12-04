import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import {
  findOrLoadUser,
  parseBody,
  setSessionCookie,
  throwIfHttpRateLimited,
} from "../../src/backend/http-route-utils.js";
import { HttpError } from "../../src/backend/http-error.js";
import { RateLimitError } from "../../src/backend/rate-limit.js";

const originalDomain = process.env.DOMAIN;

/** @param {string} body */
function request(body) {
  return /** @type {import("node:http").IncomingMessage} */ (
    /** @type {unknown} */ (Readable.from(body ? [body] : []))
  );
}

describe("http route utilities", () => {
  afterEach(() => {
    if (originalDomain === undefined) delete process.env.DOMAIN;
    else process.env.DOMAIN = originalDomain;
  });

  it("answers 429 with when to retry and logs the limit", () => {
    const log = { level: "info", message: "", timestamp: 0, context: {} };

    assert.throws(
      () =>
        throwIfHttpRateLimited(
          () => {
            throw new RateLimitError(9, { remaining: 0 });
          },
          log,
          "rateLimit",
        ),
      (error) =>
        error instanceof HttpError &&
        error.status === 429 &&
        error.headers?.["retry-after"] === "9",
    );
    assert.deepEqual(log.context, { rateLimit: { remaining: 0 } });
  });

  it("shares the session cookie across the configured domain", () => {
    process.env.DOMAIN = "plutonpoker.com";
    /** @type {string[]} */
    const cookies = [];

    setSessionCookie(
      /** @type {any} */ ({
        setHeader: (/** @type {string} */ _name, /** @type {string} */ value) =>
          cookies.push(value),
      }),
      "user-1",
    );

    assert.match(String(cookies[0]), /Domain=plutonpoker\.com;/);
  });

  it("reads an empty body as nothing and refuses one that is not JSON", async () => {
    assert.equal(await parseBody(request("")), undefined);
    await assert.rejects(parseBody(request("{")), /Invalid JSON payload/);
  });

  it("finds no user for a session nobody stored", () => {
    assert.equal(
      findOrLoadUser({}, "ghost", () => undefined),
      undefined,
    );
  });
});
