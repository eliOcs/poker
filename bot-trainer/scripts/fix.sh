#!/usr/bin/env bash
set -euo pipefail

bot_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$bot_dir"

"$bot_dir/.venv/bin/ruff" check --fix src tests scripts
"$bot_dir/.venv/bin/ruff" format src tests scripts
"$bot_dir/.venv/bin/clang-format" -i src/deepcfr/native/*.cpp src/deepcfr/native/*.hpp
terraform fmt terraform
