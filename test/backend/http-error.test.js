import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { serveRoutes } from "./serve-routes.js";

describe("handling a request error", () => {
  it("answers an unexpected error with a 500 that hides and logs its message", async (t) => {
    const lines = t.mock.method(console, "log", () => {});
    const server = await serveRoutes([
      {
        method: "GET",
        path: "/fails",
        handler: () => {
          throw new Error("database is locked");
        },
      },
    ]);
    t.after(() => server.close());

    const response = await server.request("/fails");

    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: "Internal server error",
    });
    assert.match(
      String(lines.mock.calls[0]?.arguments[0]),
      /http_request.*database is locked/,
    );
  });

  it("leaves a response that has already started alone", async (t) => {
    const server = await serveRoutes([
      {
        method: "GET",
        path: "/started",
        handler: ({ res }) => {
          res.writeHead(202);
          res.end("accepted");
          throw "not even an error";
        },
      },
    ]);
    t.after(() => server.close());

    const response = await server.request("/started");

    assert.equal(response.status, 202);
    assert.equal(await response.text(), "accepted");
  });
});
