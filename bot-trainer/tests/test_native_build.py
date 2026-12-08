import os
import subprocess
import sys
from pathlib import Path

import pytest

import deepcfr.native as native
from deepcfr.native import build_native

NATIVE_DIR = Path(native.__file__).resolve().parent


def test_a_library_newer_than_every_source_is_reused() -> None:
    library = build_native()
    built_at = library.stat().st_mtime_ns
    assert build_native() == library
    assert library.stat().st_mtime_ns == built_at


@pytest.mark.parametrize("header", sorted(NATIVE_DIR.glob("*.hpp")), ids=lambda path: path.name)
def test_editing_a_header_rebuilds_the_library(header: Path) -> None:
    library = build_native()
    built_at = library.stat().st_mtime_ns
    original = header.stat()
    edited = library.stat().st_mtime + 1
    os.utime(header, (edited, edited))
    try:
        build_native()
    finally:
        os.utime(header, ns=(original.st_atime_ns, original.st_mtime_ns))
    assert library.stat().st_mtime_ns > built_at


def test_native_lib_env_override_loads_prebuilt_library_and_rejects_missing_path(
    tmp_path: Path,
) -> None:
    missing = tmp_path / "missing.so"
    missing_proc = subprocess.run(
        [sys.executable, "-c", "from deepcfr.native import get_native_lib; get_native_lib()"],
        env={**os.environ, "DEEPCFR_NATIVE_LIB": str(missing)},
        capture_output=True,
        text=True,
        check=False,
    )
    assert missing_proc.returncode != 0
    assert "FileNotFoundError" in missing_proc.stderr
    assert not missing.exists()

    stub_cpp = tmp_path / "custom.cpp"
    custom = tmp_path / "custom.so"
    stub_cpp.write_text(
        'extern "C" {\n'
        "void eval_7cards_c(const int*, int n, int* out) { for (int i = 0; i < n; ++i) out[i] = 424242; }\n"
        "float hand_strength_pct_c() { return 0.0f; }\n"
        "long long traversal_params_size_c() { return 48; }\n"
        "void* run_traversals_c() { return nullptr; }\n"
        "int stream_traversals_c() { return 0; }\n"
        "void get_batch_result_c() {}\n"
        "void free_batch_result_c() {}\n"
        "}\n"
    )
    subprocess.run(["g++", "-shared", "-fPIC", str(stub_cpp), "-o", str(custom)], check=True)
    os.utime(custom, (1, 1))
    ok_proc = subprocess.run(
        [
            sys.executable,
            "-c",
            "import numpy as np; from deepcfr.native import eval_7cards_native; "
            "print(int(eval_7cards_native(np.arange(7, dtype=np.int32)[None, :])[0]))",
        ],
        cwd=tmp_path,
        env={**os.environ, "DEEPCFR_NATIVE_LIB": "custom.so"},
        capture_output=True,
        text=True,
        check=False,
    )
    assert ok_proc.returncode == 0, ok_proc.stderr
    assert int(ok_proc.stdout.strip()) == 424242
    assert custom.stat().st_mtime == 1
