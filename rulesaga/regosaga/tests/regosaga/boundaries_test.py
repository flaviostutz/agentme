"""The rules module stands alone, and the runtime uses only what it publishes."""

import ast
from pathlib import Path

WORKSPACE = Path(__file__).parents[3]
RULES_SRC = WORKSPACE / "regosaga" / "src" / "regosaga"
RUNTIME_SRC = WORKSPACE / "temposaga" / "src" / "temposaga"


def imported(folder: Path) -> list[tuple[Path, str]]:
    found = []
    for path in folder.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text())):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else []
            names += [node.module or ""] if isinstance(node, ast.ImportFrom) else []
            found += [(path, name) for name in names]
    return found


def test_rules_module_imports_no_runtime_workflow_or_web_library():
    forbidden = ("temposaga", "temporalio", "fastapi")
    assert [(path, name) for path, name in imported(RULES_SRC) if name.startswith(forbidden)] == []


def test_rules_module_tests_need_no_runtime():
    folders = sorted((WORKSPACE / "regosaga").glob("tests*"))
    found = [(path, name) for folder in folders for path, name in imported(folder)]
    assert [(path, name) for path, name in found if name.startswith(("temposaga", "temporalio"))] == []


def test_rules_core_imports_no_engine_or_adapter():
    forbidden = ("regopy", "regorus", "regosaga.adapters")
    assert [(path, name) for path, name in imported(RULES_SRC / "app") if name.startswith(forbidden)] == []


def test_runtime_imports_only_what_the_rules_module_publishes():
    assert [(path, name) for path, name in imported(RUNTIME_SRC) if name.startswith("regosaga.")] == []
