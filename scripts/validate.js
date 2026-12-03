import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BOT_SHARED_CONFIG_PATHS = new Set([
  "src/backend/learn-ranges.json",
  "package.json",
  "scripts/validate.js",
  ".github/workflows/ci.yml",
]);

const RELATIVE_IMPORT_RE =
  /\b(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?["'](\.[^"']+)["']/g;

/**
 * @param {string} rootDir
 * @param {string} entryRelativePath
 * @returns {Set<string>}
 */
function collectLocalJsDependencies(rootDir, entryRelativePath) {
  /** @type {Set<string>} */
  const visited = new Set();
  const queue = [entryRelativePath];

  while (queue.length > 0) {
    const rel = queue.pop();
    if (!rel || visited.has(rel)) continue;
    visited.add(rel);

    const fullPath = path.join(rootDir, rel);
    const source = fs.readFileSync(fullPath, "utf8");
    for (const match of source.matchAll(RELATIVE_IMPORT_RE)) {
      const specifier = match[1];
      if (!specifier) continue;
      const target = path
        .relative(rootDir, path.resolve(path.dirname(fullPath), specifier))
        .split(path.sep)
        .join("/");
      if (!visited.has(target)) queue.push(target);
    }
  }

  return visited;
}

/**
 * @param {string[]} changedPaths
 * @param {string} rootDir
 * @returns {{ web: boolean, bot: boolean }}
 */
export function selectValidationTargets(changedPaths, rootDir) {
  if (changedPaths.length === 0) {
    return { web: true, bot: true };
  }

  const sharedBotPaths = collectLocalJsDependencies(
    rootDir,
    "src/backend/deepcfr/serve.js",
  );
  let web = false;
  let bot = false;

  for (const filePath of changedPaths) {
    if (filePath.startsWith("bot-trainer/")) {
      bot = true;
    } else if (
      filePath.startsWith("src/backend/deepcfr/") ||
      sharedBotPaths.has(filePath) ||
      BOT_SHARED_CONFIG_PATHS.has(filePath)
    ) {
      web = true;
      bot = true;
    } else {
      web = true;
    }
  }

  return { web, bot };
}

/**
 * @param {string} rootDir
 * @returns {string[]}
 */
function listChangedPaths(rootDir) {
  const runGitZ = (/** @type {string[]} */ args) =>
    execFileSync("git", args, { cwd: rootDir, encoding: "utf8" })
      .split("\0")
      .filter(Boolean);

  const staged = runGitZ([
    "diff",
    "--cached",
    "--name-only",
    "--no-renames",
    "-z",
  ]);
  if (staged.length > 0) return staged;

  const working = new Set([
    ...runGitZ(["diff", "--name-only", "--no-renames", "-z", "HEAD"]),
    ...runGitZ(["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  return [...working].sort();
}

/**
 * @param {string} rootDir
 * @param {string} script
 */
function runNpm(rootDir, script) {
  execFileSync("npm", ["run", script], { cwd: rootDir, stdio: "inherit" });
}

function main() {
  const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  runNpm(rootDir, "slice-size");

  const targets = selectValidationTargets(listChangedPaths(rootDir), rootDir);

  if (targets.web) runNpm(rootDir, "validate:web");
  if (targets.bot) runNpm(rootDir, "validate:bot");

  runNpm(rootDir, "review");
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
