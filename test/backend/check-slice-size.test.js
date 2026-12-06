import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../../scripts/check-slice-size.sh", import.meta.url),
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
  const cwd = mkdtempSync(join(tmpdir(), "poker-slice-size-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, "init", "--quiet");
  return cwd;
}

/** @param {string} cwd @param {string} name @param {number} count */
function stageLines(cwd, name, count) {
  const lines = Array.from({ length: count }, (_, i) => `line ${i}\n`);
  writeFileSync(join(cwd, name), lines.join(""));
  git(cwd, "add", name);
}

function check(cwd) {
  return spawnSync("bash", [script], { cwd, env, encoding: "utf8" });
}

test("a commit may insert up to 500 lines", (t) => {
  const cwd = repository(t);
  stageLines(cwd, "a.js", 500);
  assert.equal(check(cwd).status, 0);

  stageLines(cwd, "a.js", 501);
  const result = check(cwd);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /insert 501 lines/);
});

test("files marked linguist-generated do not count", (t) => {
  const cwd = repository(t);
  writeFileSync(join(cwd, ".gitattributes"), "*.json linguist-generated\n");
  git(cwd, "add", ".gitattributes");
  stageLines(cwd, "data.json", 5000);
  assert.equal(check(cwd).status, 0);
});

test("deletions and renames do not count", (t) => {
  const cwd = repository(t);
  stageLines(cwd, "old.js", 400);
  stageLines(cwd, "gone.js", 400);
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
  git(cwd, "mv", "old.js", "new.js");
  git(cwd, "rm", "--quiet", "gone.js");
  stageLines(cwd, "added.js", 300);
  assert.equal(check(cwd).status, 0);
});

test("lines that change only in whitespace do not count", (t) => {
  const cwd = repository(t);
  stageLines(cwd, "a.js", 600);
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
  const indented = Array.from({ length: 600 }, (_, i) => `  line ${i}\n`);
  writeFileSync(join(cwd, "a.js"), indented.join(""));
  git(cwd, "add", "a.js");
  assert.equal(check(cwd).status, 0);
});
