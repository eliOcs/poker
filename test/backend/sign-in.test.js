import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  consumeEmailSignInToken,
  getAppOrigin,
  saveEmailSignInToken,
  SignInLinkRequest,
} from "../../src/backend/sign-in.js";

const originalAppOrigin = process.env.APP_ORIGIN;

/**
 * @param {string} token
 * @param {number} expiresInMs
 */
function saveToken(token, expiresInMs) {
  saveEmailSignInToken({
    token,
    userId: "user-1",
    email: "alice@example.com",
    expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
    returnPath: "/",
  });
}

describe("email sign-in", () => {
  afterEach(() => {
    if (originalAppOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = originalAppOrigin;
  });

  it("builds links on the configured origin without its trailing slash", () => {
    process.env.APP_ORIGIN = "https://plutonpoker.com/";

    assert.equal(getAppOrigin(), "https://plutonpoker.com");
  });

  it("refuses to build links without a configured origin", () => {
    delete process.env.APP_ORIGIN;

    assert.throws(getAppOrigin, /APP_ORIGIN is required/);
  });

  it("returns to the home page instead of another site", () => {
    for (const returnPath of ["//evil.example/steal", "https://evil.example"]) {
      const request = { email: "alice@example.com", returnPath };
      assert.equal(SignInLinkRequest.parse(request).returnPath, "/");
    }
  });

  it("sends the link to the email as typed, trimmed and in lowercase", () => {
    const request = { email: "  Alice@Example.COM " };
    assert.deepEqual(SignInLinkRequest.parse(request), {
      email: "alice@example.com",
      returnPath: "/",
    });
  });

  it("signs in only through the latest link a player asked for", () => {
    saveToken("first", 60_000);
    saveToken("second", 60_000);

    assert.equal(consumeEmailSignInToken("first"), undefined);
    assert.equal(consumeEmailSignInToken("second")?.userId, "user-1");
  });

  it("signs nobody in through an expired link", () => {
    saveToken("expired", -1);

    assert.equal(consumeEmailSignInToken("expired"), undefined);
  });
});
