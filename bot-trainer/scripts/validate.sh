#!/usr/bin/env bash
set -euo pipefail

bot_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$bot_dir"

venv_bin="$bot_dir/.venv/bin"
if [[ ! -d "$venv_bin" ]]; then
  echo "Missing $bot_dir/.venv. Run: uv sync --directory bot-trainer --extra dev" >&2
  exit 1
fi

"$venv_bin/ruff" format --check src tests scripts
"$venv_bin/ruff" check src tests scripts
"$venv_bin/basedpyright"
"$venv_bin/deptry" src
"$venv_bin/vulture"
"$venv_bin/lint-imports"
"$venv_bin/python" scripts/check_file_length.py

"$venv_bin/clang-format" --dry-run --Werror src/deepcfr/native/*.cpp src/deepcfr/native/*.hpp
"$venv_bin/clang-tidy" --quiet src/deepcfr/native/*.cpp -- -std=c++17 -fopenmp

# Each header is also compiled on its own, so it must include what it uses.
g++ -fsyntax-only -std=c++17 -fopenmp \
  -Wall -Wextra -Wpedantic -Wshadow -Wnull-dereference -Wformat=2 \
  -Wcast-align -Woverloaded-virtual -Wmisleading-indentation \
  -Wduplicated-cond -Wduplicated-branches -Wlogical-op -Wundef \
  -Werror \
  src/deepcfr/native/*.cpp src/deepcfr/native/*.hpp

"$venv_bin/pytest" -q --cov

# The native tests again on a sanitized build. Python is not instrumented, so
# AddressSanitizer must be preloaded, CPython's exit-time leaks ignored, and
# output capture off so a sanitizer report reaches the terminal. libstdc++ is
# preloaded too: AddressSanitizer binds its C++ exception interceptor at
# startup, and an extension that throws while importing (Triton without a GPU)
# aborts the run if libstdc++ was not loaded by then.
CUDA_VISIBLE_DEVICES="" DEEPCFR_NATIVE_SANITIZE=1 \
  LD_PRELOAD="$(g++ -print-file-name=libasan.so) $(g++ -print-file-name=libstdc++.so)" \
  ASAN_OPTIONS=detect_leaks=0 \
  "$venv_bin/pytest" -q -s tests/test_native_parity.py
