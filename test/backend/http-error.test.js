import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleRequestError } from "../../src/backend/http-error.js";
import { createLog } from "../../src/backend/logger.js";

/** @param {boolean} headersSent */
function createResponse(headersSent) {
  const response = {
    headersSent,
    /** @type {number|undefined} */
    status: undefined,
    body: "",
    /** @param {number} status */
    writeHead(status) {
      response.status = status;
    },
    /** @param {string} body */
    end(body) {
      response.body = body;
    },
  };
  return response;
}

describe("handling a request error", () => {
  it("answers an unexpected error with a 500 that hides and logs its message", () => {
    const response = createResponse(false);
    const log = createLog("request");

    handleRequestError(
      /** @type {any} */ (response),
      log,
      new Error("database is locked"),
    );

    assert.equal(response.status, 500);
    assert.deepEqual(JSON.parse(response.body), {
      error: "Internal server error",
    });
    assert.deepEqual(log.context.error, { message: "database is locked" });
  });

  it("leaves a response that has already started alone", () => {
    const response = createResponse(true);

    handleRequestError(
      /** @type {any} */ (response),
      createLog("request"),
      "not even an error",
    );

    assert.equal(response.status, undefined);
  });
});
