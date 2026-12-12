#!/usr/bin/env bash

set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"

status=$(git status --porcelain=v1 --untracked-files=all)
if [[ -z "$status" ]]; then
  echo "Semantic review passed: no uncommitted changes"
  exit
fi

head_sha=$(git rev-parse --verify HEAD 2>/dev/null || echo "UNBORN")
git_dir=$(git rev-parse --git-dir)
cache_file="$git_dir/semantic-review-pass"

computeRulesHash() {
  node --input-type=module -e '
    import crypto from "node:crypto";
    import fs from "node:fs";
    const hash = crypto.createHash("sha256");
    for (const file of process.argv.slice(1)) {
      hash.update(file).update("\0").update(fs.readFileSync(file)).update("\0");
    }
    process.stdout.write(hash.digest("hex"));
  ' scripts/review/rules.md scripts/review/output.schema.json scripts/review/prompt.sh
}

rules_hash=$(computeRulesHash)

computeWorktreeFingerprint() {
  node --input-type=module -e '
    import { execFileSync } from "node:child_process";
    import crypto from "node:crypto";
    import fs from "node:fs";

    const [headSha, rulesHash, statusText] = process.argv.slice(1);
    const hash = crypto.createHash("sha256");
    const runGit = (args) =>
      execFileSync("git", args, { maxBuffer: 256 * 1024 * 1024 });

    hash.update(`HEAD ${headSha}\nRULES ${rulesHash}\nSTATUS\n${statusText}\n`);
    hash.update("CACHED_DIFF\n").update(runGit(["diff", "--cached", "--binary"]));
    hash.update("WORKTREE_DIFF\n").update(runGit(["diff", "--binary"]));
    hash.update("UNTRACKED\n");

    const untracked = runGit(["ls-files", "--others", "--exclude-standard", "-z"]);
    for (const entry of untracked.toString("utf8").split("\0")) {
      if (!entry) continue;
      hash.update("FILE ").update(entry).update("\0");
      const stat = fs.lstatSync(entry);
      if (stat.isSymbolicLink()) {
        hash.update("LINK ").update(fs.readlinkSync(entry)).update("\0");
      } else if (stat.isFile()) {
        hash.update("BYTES ").update(fs.readFileSync(entry)).update("\0");
      }
    }
    process.stdout.write(hash.digest("hex"));
  ' "$head_sha" "$rules_hash" "$status"
}

isCachedPass() {
  [[ -f "$cache_file" && "$(<"$cache_file")" == "$fingerprint" ]]
}

fingerprint=$(computeWorktreeFingerprint)

if [[ -z "${REVIEW_FRESH:-}" ]] && isCachedPass; then
  echo "Semantic review passed (cached)"
  exit
fi

prompt=$(bash scripts/review/prompt.sh)
events=$(mktemp "${TMPDIR:-/tmp}/poker-review-events.XXXXXX")
output=$(mktemp "${TMPDIR:-/tmp}/poker-review.XXXXXX")
log=$(mktemp "${TMPDIR:-/tmp}/poker-review-log.XXXXXX")
trap 'rm -f "$events" "$output" "$log"' EXIT

runReview() {
  codex exec --sandbox read-only --json \
    --output-schema scripts/review/output.schema.json \
    --output-last-message "$output" - <<<"$prompt"
}

if [[ -n "${DEBUG:-}" ]]; then
  runReview | tee "$events"
elif ! runReview >"$events" 2>"$log"; then
  cat "$log" >&2
  if [[ ! -s "$log" && -s "$events" ]]; then
    cat "$events" >&2
  fi
  exit 1
fi

if [[ "$(tr -d '[:space:]' <"$output")" == '{"findings":[]}' ]]; then
  printf '%s\n' "$fingerprint" >"$cache_file"
  echo "Semantic review passed"
  exit
fi

echo "Semantic review failed:"
cat "$output"
exit 1
