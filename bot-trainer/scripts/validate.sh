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
"$venv_bin/python" scripts/check_orphans.py
"$venv_bin/python" scripts/check_file_length.py
"$venv_bin/shellcheck" -S warning scripts/*.sh bin/deepcfr-serve terraform/*.sh
terraform fmt -check -diff terraform
terraform -chdir=terraform init -backend=false -input=false >/dev/null
terraform -chdir=terraform validate

"$venv_bin/clang-format" --dry-run --Werror src/deepcfr/native/*.cpp src/deepcfr/native/*.hpp
"$venv_bin/clang-tidy" --quiet src/deepcfr/native/*.cpp -- -std=c++17 -fopenmp

cpp_warn_flags=(
  -std=c++17 -fopenmp
  -Wall -Wextra -Wpedantic -Wshadow -Wnull-dereference -Wformat=2
  -Wcast-align -Woverloaded-virtual -Wmisleading-indentation
  -Wduplicated-cond -Wduplicated-branches -Wlogical-op -Wundef
  -Werror
)
# Compile .cpp files with optimization so middle-end warnings (such as
# -Wmaybe-uninitialized and -Warray-bounds) run, and syntax-check each header
# on its own so headers include what they use.
for cpp in src/deepcfr/native/*.cpp; do
  g++ -c -O2 "${cpp_warn_flags[@]}" "$cpp" -o /dev/null
done
g++ -fsyntax-only "${cpp_warn_flags[@]}" src/deepcfr/native/*.hpp

cov_args=(--cov)
if ! "$venv_bin/python" -c "import sys, torch; sys.exit(0 if torch.cuda.is_available() else 1)"; then
  cpu_cov_cfg=$(mktemp --suffix=.toml)
  trap 'rm -f "$cpu_cov_cfg"' EXIT
  "$venv_bin/python" -c '
from pathlib import Path
import sys
text = Path("pyproject.toml").read_text()
needle = "exclude_also = [\n"
assert needle in text
Path(sys.argv[1]).write_text(text.replace(needle, needle + "    \"# cuda-only\",\n", 1))
' "$cpu_cov_cfg"
  cov_args=(--cov "--cov-config=$cpu_cov_cfg")
fi

"$venv_bin/pytest" -q "${cov_args[@]}"

# The native tests again on a sanitized build. Python is not instrumented, so
# AddressSanitizer must be preloaded, CPython's exit-time leaks ignored, and
# output capture off so a sanitizer report reaches the terminal. libstdc++ is
# preloaded too: AddressSanitizer binds its C++ exception interceptor at
# startup, and an extension that throws while importing (Triton without a GPU)
# aborts the run if libstdc++ was not loaded by then.
CUDA_VISIBLE_DEVICES="" DEEPCFR_NATIVE_SANITIZE=1 \
  LD_PRELOAD="$(g++ -print-file-name=libasan.so) $(g++ -print-file-name=libstdc++.so)" \
  ASAN_OPTIONS=detect_leaks=0 \
  "$venv_bin/pytest" -q -s tests/test_native_parity.py tests/test_rnad_rollout.py \
    "tests/test_train_resume.py::test_stop_before_first_checkpoint_and_resume_matches_uninterrupted_run[True]"

"$venv_bin/python" scripts/check_cpp_coverage.py tests/test_native_parity.py tests/test_rnad_rollout.py
