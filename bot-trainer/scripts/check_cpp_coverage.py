"""Fail when any C++ line or function in src/deepcfr/native is uncovered by tests."""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import TextIO

BOT_DIR = Path(__file__).resolve().parent.parent
NATIVE_DIR = BOT_DIR / "src" / "deepcfr" / "native"


def _require_non_negative_int(value: object, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"Expected non-negative int for gcov {field}, got {value!r}")
    return value


def collect_coverage(
    gcov_stdout: str, native_dir: Path
) -> tuple[dict[str, dict[int, int]], dict[str, dict[str, int]]]:
    root = native_dir.resolve()
    lines_by_file: dict[str, dict[int, int]] = {}
    functions_by_file: dict[str, dict[str, int]] = {}

    for raw in gcov_stdout.splitlines():
        if not raw.strip():
            continue
        record = json.loads(raw)
        for file_entry in record["files"]:
            file_path = Path(file_entry["file"]).resolve()
            if not file_path.is_relative_to(root):
                continue
            rel = file_path.relative_to(root).as_posix()
            line_counts = lines_by_file.setdefault(rel, {})
            for line in file_entry["lines"]:
                ln = _require_non_negative_int(line["line_number"], "line_number")
                count = _require_non_negative_int(line["count"], "line count")
                line_counts[ln] = line_counts.get(ln, 0) + count
            fn_counts = functions_by_file.setdefault(rel, {})
            for fn in file_entry["functions"]:
                name = str(fn["demangled_name"])
                exec_count = _require_non_negative_int(fn["execution_count"], "execution_count")
                fn_counts[name] = fn_counts.get(name, 0) + exec_count

    return lines_by_file, functions_by_file


def coverage_violations(
    lines_by_file: dict[str, dict[int, int]],
    functions_by_file: dict[str, dict[str, int]],
) -> list[str]:
    if not any(lines_by_file.values()) or not any(functions_by_file.values()):
        return ["No C++ coverage data collected for src/deepcfr/native"]

    violations: list[str] = []
    for rel in sorted(lines_by_file):
        missed_lines = sorted(ln for ln, count in lines_by_file[rel].items() if count == 0)
        if missed_lines:
            joined = ", ".join(str(ln) for ln in missed_lines)
            violations.append(f"{rel}: uncovered lines {joined}")
        missed_funcs = sorted(
            name for name, count in functions_by_file.get(rel, {}).items() if count == 0
        )
        violations.extend(f"{rel}: uncovered function {name}" for name in missed_funcs)
    return violations


def check_gcov_output(gcov_stdout: str, native_dir: Path, err: TextIO) -> int:
    lines_by_file, functions_by_file = collect_coverage(gcov_stdout, native_dir)
    violations = coverage_violations(lines_by_file, functions_by_file)
    for message in violations:
        print(message, file=err)
    return 1 if violations else 0


def _compile_instrumented_library(native_dir: Path, build_dir: Path) -> tuple[Path, list[Path]]:
    sources = sorted(native_dir.glob("*.cpp"))
    objs: list[Path] = []
    for cpp in sources:
        obj = build_dir / f"{cpp.stem}.o"
        subprocess.run(
            [
                "g++",
                "-O0",
                "-g",
                "--coverage",
                "-fopenmp",
                "-fPIC",
                "-std=c++17",
                "-c",
                str(cpp),
                "-o",
                str(obj),
            ],
            check=True,
        )
        objs.append(obj)
    so_path = build_dir / "libfast_trav-cov.so"
    subprocess.run(
        [
            "g++",
            "--coverage",
            "-fopenmp",
            "-shared",
            "-fPIC",
            *(str(obj) for obj in objs),
            "-o",
            str(so_path),
        ],
        check=True,
    )
    return so_path, objs


def main(argv: list[str]) -> int:
    test_args = argv[1:]
    if not test_args:
        raise ValueError("Expected at least one pytest target argument")
    with tempfile.TemporaryDirectory() as tmp:
        build_dir = Path(tmp)
        so_path, objs = _compile_instrumented_library(NATIVE_DIR, build_dir)
        env = {
            **os.environ,
            "CUDA_VISIBLE_DEVICES": "",
            "DEEPCFR_NATIVE_LIB": str(so_path),
        }
        subprocess.run(
            [sys.executable, "-m", "pytest", "-q", *test_args],
            cwd=BOT_DIR,
            env=env,
            check=True,
        )
        gcov = subprocess.run(
            ["gcov", "--json-format", "--stdout", *(str(obj) for obj in objs)],
            cwd=build_dir,
            capture_output=True,
            text=True,
            check=True,
        )
        return check_gcov_output(gcov.stdout, NATIVE_DIR, sys.stderr)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
