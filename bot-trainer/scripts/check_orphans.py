"""Fail when a module in deepcfr is unreachable from its CLI entry point."""

import sys
from collections.abc import Iterable, Mapping

import grimp

ROOT_PACKAGE = "deepcfr"
ENTRY_POINT = "deepcfr.cli"


def find_orphan_modules(
    modules: Iterable[str],
    imports_by_module: Mapping[str, Iterable[str]],
    entry_point: str,
) -> list[str]:
    all_modules = set(modules)
    if entry_point not in all_modules:
        raise ValueError(f"Unknown entry point: {entry_point}")

    reachable: set[str] = set()
    stack = [entry_point]
    while stack:
        current = stack.pop()
        if current in reachable:
            continue
        reachable.add(current)
        _enqueue_neighbors(current, all_modules, imports_by_module, reachable, stack)

    return sorted(all_modules - reachable)


def _enqueue_neighbors(
    module: str,
    all_modules: set[str],
    imports_by_module: Mapping[str, Iterable[str]],
    reachable: set[str],
    stack: list[str],
) -> None:
    parts = module.split(".")
    stack.extend(
        parent
        for depth in range(1, len(parts))
        if (parent := ".".join(parts[:depth])) in all_modules and parent not in reachable
    )
    stack.extend(
        target
        for target in imports_by_module.get(module, ())
        if target in all_modules and target not in reachable
    )


def main() -> int:
    graph = grimp.build_graph(ROOT_PACKAGE, cache_dir=None)
    imports_by_module = {
        module: graph.find_modules_directly_imported_by(module) for module in graph.modules
    }
    orphans = find_orphan_modules(graph.modules, imports_by_module, ENTRY_POINT)
    for orphan in orphans:
        print(f"{orphan}: unreachable from {ENTRY_POINT}", file=sys.stderr)
    return 1 if orphans else 0


if __name__ == "__main__":
    sys.exit(main())
