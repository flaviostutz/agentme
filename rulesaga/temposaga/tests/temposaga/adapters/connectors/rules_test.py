import ast
import shutil
from pathlib import Path

import pytest
from order_payment.models import MODELS as CATALOG

from regosaga import EvaluationError
from support import RULES
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.app.evaluation.processor import Processor

SRC = Path(__file__).parents[4] / "src" / "temposaga"


def test_changed_rules_without_version_bump_do_not_load(tmp_path):
    shutil.copytree(RULES, tmp_path / "rules")
    (tmp_path / "rules" / "order" / "rules" / "extra.rego").write_text("package rules.extra\n")
    with pytest.raises(EvaluationError, match="changed since the last build"):
        Processor(CATALOG, RegoEngine(tmp_path / "rules"))


def test_core_imports_no_engine_workflow_or_web_library():
    forbidden = ("regopy", "regorus", "temporalio", "fastapi", "temposaga.adapters")
    for path in (SRC / "app").rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text())):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else []
            names += [node.module or ""] if isinstance(node, ast.ImportFrom) else []
            assert not [n for n in names if n.startswith(forbidden)], path
