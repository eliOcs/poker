import test from "node:test";
import assert from "node:assert/strict";
import { listStaticImports } from "../../src/backend/module-preloads.js";

/** @param {Record<string, string>} modules */
const reader = (modules) => (/** @type {string} */ url) => modules[url];

test("lists the modules an entry imports, directly or not, once each", () => {
  const modules = reader({
    "/src/app.js": `import { a } from "./a.js";\nimport "../shared/b.js";`,
    "/src/a.js": `export * from "/shared/b.js"; import {x} from './a.js';`,
    "/shared/b.js": "export const b = 1;",
  });

  assert.deepEqual(listStaticImports("/src/app.js", {}, modules).toSorted(), [
    "/shared/b.js",
    "/src/a.js",
    "/src/app.js",
  ]);
});

test("resolves bare names through the import map, by name or prefix", () => {
  const modules = reader({
    "/app.js": `import {html} from "lit";import{x}from"lit/directives/x.js";import "zod";`,
    "/lib/lit/index.js": "",
    "/lib/lit/directives/x.js": "",
  });
  const importMap = { lit: "/lib/lit/index.js", "lit/": "/lib/lit/" };

  assert.deepEqual(
    listStaticImports("/app.js", importMap, modules).toSorted(),
    ["/app.js", "/lib/lit/directives/x.js", "/lib/lit/index.js"],
  );
});

test("leaves out modules imported only when needed", () => {
  const modules = reader({
    "/app.js": `void import("./lazy.js");`,
    "/lazy.js": "",
  });

  assert.deepEqual(listStaticImports("/app.js", {}, modules), ["/app.js"]);
});
