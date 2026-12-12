#!/usr/bin/env bash

set -euo pipefail
shopt -s inherit_errexit

review_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd "$(git rev-parse --show-toplevel)"

not_generated=':(exclude,attr:linguist-generated)'

untrackedDiffs() {
  git ls-files --others --exclude-standard -z -- . "$not_generated" |
    while IFS= read -r -d '' file; do
      git diff --no-index --no-color --no-ext-diff -- /dev/null "$file" ||
        [[ $? -eq 1 ]]
    done
}

rules=$(<"$review_dir/rules.md")
changed_files=$(git status --short --untracked-files=all)
tracked_diff=$(git diff HEAD --function-context --no-color --no-ext-diff -- . "$not_generated")
untracked_diff=$(untrackedDiffs)

cat <<EOF
Review the uncommitted changes below against the repository's semantic review rules.

This review runs as the last step of \`npm run validate\`, after all its checks passed on these changes: formatting, linting, type checking, unit, end-to-end and UI catalog tests, coverage, dead code, duplication and architecture boundaries. Do not run tests, type checks, linters, coverage, npm scripts or another review agent, do not search the web, and do not modify files.

The diff shows each changed function whole, and the rules below state the principles they enforce. Judge from them alone when you can. Read other code only when a finding depends on it, such as a caller or the definition of a changed type, and then read just the lines you need, not whole files or docs. Generated files appear in the summary but not in the diff.

Report only high and critical issues introduced by a changed line: a bug that will reach players or operators, or a rule violation serious enough that the commit should not land as it is. Leave out medium and low issues, such as edge cases this project's workflow does not produce, redundant but harmless code or assertions, wording, naming and style preferences, and improvements that would merely be nicer. When unsure whether an issue is high, leave it out. Use the rule heading as the finding's rule value. Return an empty findings array when nothing high or critical remains.

<semantic-review-rules>
$rules
</semantic-review-rules>

<changed-files>
$changed_files
</changed-files>

<diff>
$tracked_diff
$untracked_diff
</diff>
EOF
