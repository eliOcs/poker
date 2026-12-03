import os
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
