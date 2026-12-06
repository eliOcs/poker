#!/usr/bin/env bash
set -euo pipefail

limit=500
inserted=$(git diff --cached --numstat -M --ignore-all-space -- ':(exclude,attr:linguist-generated)' |
  awk '$1 != "-" { sum += $1 } END { print sum + 0 }')

if ((inserted > limit)); then
  echo "Staged changes insert $inserted lines; a commit may insert at most $limit." >&2
  echo "Lines that change only in whitespace, such as re-indented ones, and" >&2
  echo "files marked linguist-generated in .gitattributes do not count." >&2
  echo "Split the work into smaller vertical slices." >&2
  exit 1
fi
