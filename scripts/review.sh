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
cache_file="$git_dir/semantic-review-cache.json"

computeRulesHash() {
  node --input-type=module -e '
    import crypto from "node:crypto";
    import fs from "node:fs";
    const hash = crypto.createHash("sha256");
    for (const file of process.argv.slice(1)) {
      hash.update(file).update("\0").update(fs.readFileSync(file)).update("\0");
    }
    process.stdout.write(hash.digest("hex"));
  ' scripts/review/rules.md scripts/review/output.schema.json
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

readCacheState() {
  node --input-type=module -e '
    import fs from "node:fs";
    const [cachePath, fingerprint, head, rulesHash] = process.argv.slice(1);
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Invalid review cache format in ${cachePath}`);
    }
    if (parsed.status === "passed") {
      if (typeof parsed.fingerprint !== "string" || parsed.fingerprint.length === 0) {
        throw new Error(`Invalid passed review cache in ${cachePath}`);
      }
      process.stdout.write(parsed.fingerprint === fingerprint ? "PASSED" : "MISS");
      process.exit(0);
    }
    if (parsed.status === "failed") {
      if (
        typeof parsed.head !== "string" || parsed.head.length === 0 ||
        typeof parsed.rulesHash !== "string" || parsed.rulesHash.length === 0 ||
        typeof parsed.sessionId !== "string" || parsed.sessionId.length === 0
      ) {
        throw new Error(`Invalid failed review cache in ${cachePath}`);
      }
      if (parsed.head === head && parsed.rulesHash === rulesHash) {
        process.stdout.write(`RESUME ${parsed.sessionId}`);
      } else {
        process.stdout.write("MISS");
      }
      process.exit(0);
    }
    throw new Error(`Unknown review cache status in ${cachePath}`);
  ' "$cache_file" "$fingerprint" "$head_sha" "$rules_hash"
}

writeCacheState() {
  local tmp_cache
  tmp_cache=$(mktemp "$git_dir/semantic-review-cache.XXXXXX")
  if ! node --input-type=module -e '
    import fs from "node:fs";
    const [targetPath, mode, ...rest] = process.argv.slice(1);
    let payload;
    if (mode === "passed") {
      payload = { status: "passed", fingerprint: rest[0] };
    } else if (mode === "failed") {
      payload = { status: "failed", head: rest[0], rulesHash: rest[1], sessionId: rest[2] };
    } else {
      throw new Error(`Unknown cache write mode: ${mode}`);
    }
    fs.writeFileSync(targetPath, `${JSON.stringify(payload)}\n`, "utf8");
  ' "$tmp_cache" "$@"; then
    rm -f "$tmp_cache"
    return 1
  fi
  mv "$tmp_cache" "$cache_file"
}

extractSessionId() {
  node --input-type=module -e '
    import fs from "node:fs";
    const lines = fs.readFileSync(process.argv[1], "utf8").split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      const event = JSON.parse(line);
      if (
        event &&
        event.type === "thread.started" &&
        typeof event.thread_id === "string" &&
        event.thread_id.length > 0
      ) {
        process.stdout.write(event.thread_id);
        process.exit(0);
      }
    }
    throw new Error("Missing thread.started event in Codex JSON output");
  ' "$events"
}

fingerprint=$(computeWorktreeFingerprint)
resume_session_id=""

if [[ -z "${REVIEW_FRESH:-}" && -f "$cache_file" ]]; then
  cache_state=$(readCacheState)
  if [[ "$cache_state" == "PASSED" ]]; then
    echo "Semantic review passed (cached)"
    exit
  elif [[ "$cache_state" == RESUME\ * ]]; then
    resume_session_id="${cache_state#RESUME }"
  fi
fi

rules=$(<scripts/review/rules.md)
fresh_prompt="Review the uncommitted changes against the repository's semantic review rules below.

Do not modify files or run npm scripts, tests, or Codex. You may inspect the diff and surrounding code. Return a finding only for a high-confidence violation introduced by a changed line. Use the rule heading as the finding's rule value. Return an empty findings array when all changes pass.

<semantic-review-rules>
$rules
</semantic-review-rules>"

resume_prompt="The findings from the previous review have been addressed. Re-inspect the current uncommitted changes against the semantic review rules.

Verify whether each previously reported finding is resolved and check any newly modified lines for high-confidence violations. Do not modify files or run npm scripts, tests, or Codex. Use the rule heading as the finding's rule value. Return an empty findings array when all changes pass."

events=$(mktemp "${TMPDIR:-/tmp}/poker-review-events.XXXXXX")
output=$(mktemp "${TMPDIR:-/tmp}/poker-review.XXXXXX")
log=$(mktemp "${TMPDIR:-/tmp}/poker-review-log.XXXXXX")
trap 'rm -f "$events" "$output" "$log"' EXIT

runReview() {
  local args=(
    --json
    --output-schema scripts/review/output.schema.json
    --output-last-message "$output"
  )
  if [[ -n "$resume_session_id" ]]; then
    codex exec --sandbox read-only resume "${args[@]}" "$resume_session_id" - <<<"$resume_prompt"
  else
    codex exec --sandbox read-only "${args[@]}" - <<<"$fresh_prompt"
  fi
}

if [[ -n "$resume_session_id" ]]; then
  echo "Resuming semantic review session $resume_session_id"
fi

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
  writeCacheState passed "$fingerprint"
  echo "Semantic review passed"
  exit
fi

session_id=$(extractSessionId)
writeCacheState failed "$head_sha" "$rules_hash" "$session_id"
echo "Semantic review failed:"
cat "$output"
exit 1
