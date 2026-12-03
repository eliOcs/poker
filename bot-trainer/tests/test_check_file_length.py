import importlib.util
from pathlib import Path
from types import ModuleType


def _load_checker() -> ModuleType:
    path = Path(__file__).resolve().parent.parent / "scripts" / "check_file_length.py"
    spec = importlib.util.spec_from_file_location("check_file_length", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


checker = _load_checker()


def test_blank_and_comment_lines_do_not_count_in_python() -> None:
    text = "import os\n\n# a comment\n    # indented comment\nx = 1  # trailing comment\n"
    assert checker.counted_lines(text, ".py") == 2


def test_line_and_block_comments_do_not_count_in_cpp() -> None:
    text = "// line\nint a = 1;\n/* block\n   spanning lines\n*/\n\nint b = 2; /* trailing */\n"
    assert checker.counted_lines(text, ".cpp") == 2


def test_code_after_a_closing_block_comment_counts() -> None:
    assert checker.counted_lines("/* note\n*/ int a = 1;\n", ".hpp") == 1


def test_block_comment_markers_inside_line_comments_and_strings_stay_inert() -> None:
    text = '// see /* here\nint a = 1;\nconst char* s = "/*";\nint b = 2;\n// */\n'
    assert checker.counted_lines(text, ".cpp") == 3


def test_comment_markers_inside_a_raw_string_stay_inert() -> None:
    text = 'const char* s = R"x(\n// not a comment\n/* nor this\n)x";\n'
    assert checker.counted_lines(text, ".cpp") == 4


def test_a_form_feed_does_not_merge_python_lines() -> None:
    assert checker.counted_lines("x = 1\n\fdef f():\n    pass\n", ".py") == 3


def test_hash_lines_inside_a_python_string_count() -> None:
    text = 'TEXT = """\n# not a comment\n"""\n'
    assert checker.counted_lines(text, ".py") == 3


def test_a_file_at_the_limit_passes_and_one_line_more_fails() -> None:
    limit = checker.MAX_LINES
    assert checker.length_violations({"a.py": limit}, set()) == []
    assert checker.length_violations({"a.py": limit + 1}, set()) == [
        f"a.py: {limit + 1} lines, over the {limit}-line limit"
    ]


def test_a_file_still_to_split_may_exceed_the_limit_until_it_fits() -> None:
    limit = checker.MAX_LINES
    assert checker.length_violations({"big.py": limit + 1}, {"big.py"}) == []
    assert checker.length_violations({"big.py": limit}, {"big.py"}) == [
        f"big.py fits within {limit} lines: remove it from FILES_STILL_TO_SPLIT"
    ]
