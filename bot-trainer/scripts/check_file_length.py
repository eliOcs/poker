"""Fail when a source file is longer than the web app's ESLint max-lines limit.

Like ESLint's ``skipBlankLines`` and ``skipComments``, blank lines and lines
holding only a comment do not count.
"""

import io
import re
import sys
import tokenize
from pathlib import Path

MAX_LINES = 500
SOURCE_GLOBS = ("src/**/*.py", "tests/**/*.py", "scripts/**/*.py", "src/**/*.cpp", "src/**/*.hpp")
_CPP_STRING_OR_COMMENT = re.compile(
    r"""R"([^(\s]*)\(.*?\)\1"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|//[^\n]*|/\*.*?\*/""",
    re.DOTALL,
)
_PYTHON_NON_CODE_TOKENS = {
    tokenize.COMMENT,
    tokenize.NL,
    tokenize.NEWLINE,
    tokenize.INDENT,
    tokenize.DEDENT,
    tokenize.ENDMARKER,
}

FILES_STILL_TO_SPLIT = {
    "src/deepcfr/native/fast_trav.cpp",
    "src/deepcfr/trainer_nlhe.py",
    "src/deepcfr/cli.py",
    "src/deepcfr/games/nlhe6max.py",
    "src/deepcfr/evaluator.py",
}


def _non_blank_line_numbers(text: str) -> set[int]:
    return {number for number, line in enumerate(text.split("\n"), 1) if line.strip()}


def _blank_out_cpp_comment(match: re.Match[str]) -> str:
    token = match.group()
    return token if token[0] in "R\"'" else "\n" * token.count("\n")


def _cpp_code_line_numbers(text: str) -> set[int]:
    code = _CPP_STRING_OR_COMMENT.sub(_blank_out_cpp_comment, text)
    return _non_blank_line_numbers(code)


def _python_code_line_numbers(text: str) -> set[int]:
    numbers: set[int] = set()
    for token in tokenize.generate_tokens(io.StringIO(text).readline):
        if token.type not in _PYTHON_NON_CODE_TOKENS:
            numbers.update(range(token.start[0], token.end[0] + 1))
    return numbers


def counted_lines(text: str, suffix: str) -> int:
    code_lines = (
        _python_code_line_numbers(text) if suffix == ".py" else _cpp_code_line_numbers(text)
    )
    return len(code_lines & _non_blank_line_numbers(text))


def length_violations(lengths: dict[str, int], still_to_split: set[str]) -> list[str]:
    too_long = sorted(p for p, n in lengths.items() if n > MAX_LINES and p not in still_to_split)
    fitting = sorted(p for p in still_to_split if lengths.get(p, 0) <= MAX_LINES)
    return [f"{p}: {lengths[p]} lines, over the {MAX_LINES}-line limit" for p in too_long] + [
        f"{p} fits within {MAX_LINES} lines: remove it from FILES_STILL_TO_SPLIT" for p in fitting
    ]


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    lengths = {
        path.relative_to(root).as_posix(): counted_lines(path.read_text(), path.suffix)
        for pattern in SOURCE_GLOBS
        for path in root.glob(pattern)
    }
    violations = length_violations(lengths, FILES_STILL_TO_SPLIT)
    for message in violations:
        print(message, file=sys.stderr)
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
