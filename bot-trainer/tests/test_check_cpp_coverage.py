import importlib.util
import io
import json
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest

BOT_DIR = Path(__file__).resolve().parent.parent
SCRIPT_PATH = BOT_DIR / "scripts" / "check_cpp_coverage.py"


def _load_checker() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_cpp_coverage", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


checker = _load_checker()


def test_collect_coverage_merges_translation_units_and_filters_external_headers(
    tmp_path: Path,
) -> None:
    native_dir = tmp_path / "native"
    native_dir.mkdir()
    header = native_dir / "poker.hpp"
    external = tmp_path / "system.hpp"

    tu1 = json.dumps(
        {
            "files": [
                {
                    "file": str(header),
                    "lines": [{"line_number": 10, "count": 0}, {"line_number": 11, "count": 2}],
                    "functions": [{"demangled_name": "foo()", "execution_count": 0}],
                },
                {
                    "file": str(external),
                    "lines": [{"line_number": 5, "count": 0}],
                    "functions": [{"demangled_name": "ext()", "execution_count": 0}],
                },
            ]
        }
    )
    tu2 = json.dumps(
        {
            "files": [
                {
                    "file": str(header),
                    "lines": [{"line_number": 10, "count": 3}, {"line_number": 11, "count": 0}],
                    "functions": [{"demangled_name": "foo()", "execution_count": 1}],
                }
            ]
        }
    )

    err = io.StringIO()
    assert checker.check_gcov_output(f"{tu1}\n{tu2}\n", native_dir, err) == 0
    assert err.getvalue() == ""


def test_check_gcov_output_reports_uncovered_lines_functions_and_empty_data(tmp_path: Path) -> None:
    native_dir = tmp_path / "native"
    native_dir.mkdir()

    for empty_record in (
        "",
        json.dumps(
            {"files": [{"file": str(native_dir / "rules.cpp"), "lines": [], "functions": []}]}
        ),
        json.dumps(
            {
                "files": [
                    {
                        "file": str(native_dir / "rules.cpp"),
                        "lines": [{"line_number": 4, "count": 1}],
                        "functions": [],
                    }
                ]
            }
        ),
    ):
        empty_err = io.StringIO()
        assert checker.check_gcov_output(empty_record, native_dir, empty_err) == 1
        assert empty_err.getvalue() == "No C++ coverage data collected for src/deepcfr/native\n"

    record = json.dumps(
        {
            "files": [
                {
                    "file": str(native_dir / "rules.cpp"),
                    "lines": [
                        {"line_number": 4, "count": 1},
                        {"line_number": 9, "count": 0},
                        {"line_number": 12, "count": 0},
                    ],
                    "functions": [
                        {"demangled_name": "live()", "execution_count": 1},
                        {"demangled_name": "dead()", "execution_count": 0},
                    ],
                }
            ]
        }
    )
    err = io.StringIO()
    assert checker.check_gcov_output(record, native_dir, err) == 1
    assert err.getvalue() == (
        "rules.cpp: uncovered lines 9, 12\nrules.cpp: uncovered function dead()\n"
    )

    for bad_lines, bad_funcs in (
        ([{"line_number": 4, "count": -1}], [{"demangled_name": "live()", "execution_count": 1}]),
        ([{"line_number": 4, "count": True}], [{"demangled_name": "live()", "execution_count": 1}]),
        ([{"line_number": "4", "count": 1}], [{"demangled_name": "live()", "execution_count": 1}]),
        ([{"line_number": 4, "count": 1}], [{"demangled_name": "live()", "execution_count": -1}]),
        ([{"line_number": 4, "count": 1}], [{"demangled_name": "live()", "execution_count": True}]),
    ):
        bad_report = json.dumps(
            {
                "files": [
                    {
                        "file": str(native_dir / "rules.cpp"),
                        "lines": bad_lines,
                        "functions": bad_funcs,
                    }
                ]
            }
        )
        with pytest.raises(ValueError, match="non-negative int"):
            checker.check_gcov_output(bad_report, native_dir, io.StringIO())


def test_script_exits_nonzero_when_partial_suite_leaves_cpp_uncovered(tmp_path: Path) -> None:
    partial_test = tmp_path / "test_partial.py"
    partial_test.write_text(
        "import numpy as np\n"
        "from deepcfr.native import eval_7cards_native\n"
        "def test_eval_only() -> None:\n"
        "    assert int(eval_7cards_native(np.arange(7, dtype=np.int32)[None, :])[0]) == 0x701000\n"
    )
    res = subprocess.run(
        [sys.executable, str(SCRIPT_PATH), str(partial_test)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 1
    assert "deal.cpp: uncovered lines" in res.stderr
    assert "fast_trav.cpp: uncovered function" in res.stderr

    with pytest.raises(ValueError, match="Expected at least one pytest target argument"):
        checker.main(["check_cpp_coverage.py"])
