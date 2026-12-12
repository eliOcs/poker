import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../../scripts/review/prompt.sh", import.meta.url),
);
// Git hooks export GIT_DIR and GIT_INDEX_FILE, which would point these
// commands at the repository being committed instead of the temporary one.
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

/** @param {string} cwd @param {string[]} args */
function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), "poker-review-prompt-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, "init", "--quiet");
  return cwd;
}

/** @param {string} cwd @param {Record<string, string>} files */
function commit(cwd, files) {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(cwd, name), content);
  }
  git(cwd, "add", ".");
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
}

function prompt(cwd) {
  return spawnSync("bash", [script], { cwd, env, encoding: "utf8" });
}

const longFunction = (middle) =>
  [
    "function first() {",
    ...Array.from({ length: 20 }, (_, i) => `  const line${i} = ${i};`),
    `  return ${middle};`,
    ...Array.from({ length: 20 }, (_, i) => `  const tail${i} = ${i};`),
    "}",
    "",
  ].join("\n");

test("the prompt carries the review rules", (t) => {
  const cwd = repository(t);
  commit(cwd, { "a.js": "1\n" });
  writeFileSync(join(cwd, "a.js"), "2\n");
  assert.match(prompt(cwd).stdout, /<semantic-review-rules>\n# Semantic/);
});

test("a changed function appears whole", (t) => {
  const cwd = repository(t);
  commit(cwd, { "a.js": longFunction("old") });
  writeFileSync(join(cwd, "a.js"), longFunction("new"));
  const { stdout } = prompt(cwd);
  assert.match(stdout, /^ function first\(\) \{$/m);
  assert.match(stdout, /^ {3}const tail19 = 19;$/m);
});

test("a new untracked file appears with its content", (t) => {
  const cwd = repository(t);
  commit(cwd, { "a.js": "1\n" });
  writeFileSync(join(cwd, "new.js"), "export const added = 1;\n");
  const { stdout } = prompt(cwd);
  assert.match(stdout, /^\?\? new\.js$/m);
  assert.match(stdout, /^\+export const added = 1;$/m);
});

test("generated files are listed without their content", (t) => {
  const cwd = repository(t);
  commit(cwd, {
    ".gitattributes": "*.json linguist-generated\n",
    "tracked.json": "[]\n",
  });
  writeFileSync(join(cwd, "tracked.json"), '["tracked change"]\n');
  writeFileSync(join(cwd, "untracked.json"), '["untracked change"]\n');
  const { stdout } = prompt(cwd);
  assert.match(stdout, /^ M tracked\.json$/m);
  assert.match(stdout, /^\?\? untracked\.json$/m);
  assert.doesNotMatch(stdout, /change"\]/);
});

test("fails instead of printing a prompt without the diff", (t) => {
  const cwd = repository(t);
  writeFileSync(join(cwd, "a.js"), "1\n");
  const result = prompt(cwd);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
});
