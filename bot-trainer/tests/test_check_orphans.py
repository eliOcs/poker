import importlib.util
import os
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest

SCRIPT_PATH = Path(__file__).resolve().parent.parent / "scripts" / "check_orphans.py"


def _load_checker() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_orphans", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


checker = _load_checker()


def test_find_orphan_modules_detects_unreachable_modules_and_cycles() -> None:
    modules = ["pkg", "pkg.cli", "pkg.core", "pkg.dead_a", "pkg.dead_b"]
    imports = {
        "pkg.cli": ["pkg.core"],
        "pkg.dead_a": ["pkg.dead_b"],
        "pkg.dead_b": ["pkg.dead_a"],
    }
    assert checker.find_orphan_modules(modules, imports, "pkg.cli") == [
        "pkg.dead_a",
        "pkg.dead_b",
    ]


def test_find_orphan_modules_traverses_ancestor_package_inits() -> None:
    modules = ["pkg", "pkg.cli", "pkg.sub", "pkg.sub.a", "pkg.sub.b"]
    imports = {
        "pkg.cli": ["pkg.sub.a"],
        "pkg.sub": ["pkg.sub.b"],
    }
    assert checker.find_orphan_modules(modules, imports, "pkg.cli") == []


def test_find_orphan_modules_rejects_unknown_entry_point() -> None:
    with pytest.raises(ValueError, match=r"Unknown entry point: pkg\.missing"):
        checker.find_orphan_modules(["pkg.cli"], {}, "pkg.missing")


def test_script_exits_zero_for_live_package_and_nonzero_on_orphan(tmp_path: Path) -> None:
    live = subprocess.run(
        [sys.executable, str(SCRIPT_PATH)],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert live.returncode == 0
    assert live.stderr == ""
    assert not (tmp_path / ".grimp_cache").exists()

    pkg = tmp_path / "deepcfr"
    pkg.mkdir()
    (pkg / "__init__.py").write_text("")
    (pkg / "cli.py").write_text("import deepcfr.used\n")
    (pkg / "used.py").write_text("VALUE = 1\n")
    (pkg / "unused.py").write_text("VALUE = 2\n")
    env = {**os.environ, "PYTHONPATH": str(tmp_path)}
    failed = subprocess.run(
        [sys.executable, str(SCRIPT_PATH)],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert failed.returncode == 1
    assert failed.stderr == "deepcfr.unused: unreachable from deepcfr.cli\n"
