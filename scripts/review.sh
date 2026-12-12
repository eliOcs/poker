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
schema=scripts/review/output.schema.json
events=$(mktemp "${TMPDIR:-/tmp}/poker-review-events.XXXXXX")
output=$(mktemp "${TMPDIR:-/tmp}/poker-review.XXXXXX")
log=$(mktemp "${TMPDIR:-/tmp}/poker-review-log.XXXXXX")
trap 'rm -f "$events" "$output" "$log"' EXIT

reviewWithCodex() {
  codex exec --sandbox read-only --json --output-schema "$schema" \
    --output-last-message "$output" -
}

reviewWithClaude() {
  claude --print --output-format json --json-schema "$(<"$schema")" \
    --tools Read,Grep,Glob --permission-mode dontAsk --no-session-persistence
}

# agy rejects a prompt on stdin unless it comes as a stream-json message, and
# one argument cannot hold the largest diffs.
reviewWithAgy() {
  node -e '
    const content = require("node:fs").readFileSync(0, "utf8");
    console.log(JSON.stringify({ event: "user", message: { content } }));
  ' | agy --mode plan --effort high --input-format stream-json \
    --output-format stream-json --json-schema "$schema"
}

extractClaudeFindings() {
  node -e '
    const result = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (!result.structured_output) process.exit(1);
    console.log(JSON.stringify(result.structured_output));
  ' <"$events" >"$output"
}

extractAgyFindings() {
  node -e '
    const events = require("node:fs").readFileSync(0, "utf8").trim().split("\n");
    const { result } = JSON.parse(events.at(-1));
    if (!result?.structured_output) process.exit(1);
    console.log(JSON.stringify(result.structured_output));
  ' <"$events" >"$output"
}

provider=${REVIEW_PROVIDER:-claude}
case "$provider" in
  claude) runReview=reviewWithClaude extractFindings=extractClaudeFindings ;;
  codex) runReview=reviewWithCodex extractFindings=true ;;
  agy) runReview=reviewWithAgy extractFindings=extractAgyFindings ;;
  *)
    echo "Unknown REVIEW_PROVIDER '$provider': use claude, codex or agy" >&2
    exit 1
    ;;
esac

if [[ -n "${DEBUG:-}" ]]; then
  "$runReview" <<<"$prompt" | tee "$events"
elif ! "$runReview" <<<"$prompt" >"$events" 2>"$log"; then
  cat "$log" >&2
  if [[ ! -s "$log" && -s "$events" ]]; then
    cat "$events" >&2
  fi
  exit 1
fi

if ! "$extractFindings"; then
  echo "Semantic review ($provider) returned no findings:" >&2
  cat "$events" >&2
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
