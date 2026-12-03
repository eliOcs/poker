#!/usr/bin/env bash
set -euo pipefail

bot_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$bot_dir"

venv_bin="$bot_dir/.venv/bin"
if [[ ! -d "$venv_bin" ]]; then
  echo "Missing $bot_dir/.venv. Run: uv sync --directory bot-trainer --extra dev" >&2
  exit 1
fi

"$venv_bin/ruff" format --check src tests
"$venv_bin/ruff" check src tests
"$venv_bin/basedpyright"
"$venv_bin/deptry" src
"$venv_bin/vulture"
"$venv_bin/lint-imports"

"$venv_bin/clang-format" --dry-run --Werror src/deepcfr/native/fast_trav.cpp
"$venv_bin/clang-tidy" --quiet src/deepcfr/native/fast_trav.cpp -- -std=c++17 -fopenmp

g++ -fsyntax-only -std=c++17 -fopenmp \
  -Wall -Wextra -Wpedantic -Wshadow -Wnull-dereference -Wformat=2 \
  -Wcast-align -Woverloaded-virtual -Wmisleading-indentation \
  -Wduplicated-cond -Wduplicated-branches -Wlogical-op -Wundef \
  -Werror \
  src/deepcfr/native/fast_trav.cpp

"$venv_bin/pytest" -q
