"""The regopy engine must agree with the reference OPA implementation."""

import ast
import json
import shutil
import subprocess
from pathlib import Path

import pytest
from order_payment.models import MODELS as CATALOG

from rulesaga.adapters.connectors.rego import engine
from rulesaga.app.evaluation.ports import EvaluationError
from rulesaga.app.evaluation.processor import Processor
from support import ENGINE, RULES, Case, order

SRC = Path(__file__).parents[4] / "src" / "rulesaga"


def facts_samples():
    case = Case()
    case.input(order(90_000))
    yield case.facts
    case.approve()
    yield case.facts
    case.paid()
    case.input({"order_id": "o1"}, "input.order.delivery")
    yield case.facts
    other = Case()
    other.input(order())
    other.run(at=5000)
    yield other.facts


def canonical(evaluation):
    return [sorted(json.dumps(o, sort_keys=True) for o in part) for part in evaluation]


def test_regopy_matches_opa(tmp_path):
    for facts in facts_samples():
        source = tmp_path / "input.json"
        source.write_text(json.dumps({"facts": facts}))
        command = [shutil.which("opa") or "", "eval", "-f", "json", "-i", str(source), "-d", str(engine.LIB_DIR)]
        done = subprocess.run(
            [*command, *[a for f in engine.rule_files(RULES) for a in ("-d", str(f))], "data.rules"],
            capture_output=True,
            check=True,
        )
        tree = json.loads(done.stdout)["result"][0]["expressions"][0]["value"]
        assert canonical(engine.collect(tree, ENGINE.packages)) == canonical(ENGINE.evaluate(facts))


@pytest.mark.parametrize(
    "body",
    [
        'x := 1 if true\nx := 2 if true\nemit contains {"name": "derived.app.a", "rule": "r", "value": x} if true\n',
        'emit contains {"name": "derived.app.a", "rule": "r", "value": 1 / 0} if true\n',
        'emit contains {"name": "derived.app.a", "rule": "r"} if nope.nothing(1)\n',
        'emit contains {"value": 1} if true\n',
    ],
)
def test_broken_rules_raise_instead_of_returning_nothing(tmp_path, body):
    (tmp_path / "a.rego").write_text("package rules.a\nimport rego.v1\n" + body)
    engine.write_manifest(tmp_path, {"catalog": "", "depends_on": {}})
    with pytest.raises(EvaluationError):
        engine.RegoEngine(tmp_path).evaluate({})


@pytest.mark.parametrize(
    ("condition", "text"),
    [
        ('text == "José"', "José"),
        ('text == "東京"', "東京"),
        ("count(text) == 4", "José"),
        ("count(text) == 1", "😀"),
        ('text == "a\\nb \\"q\\" c\\\\d"', 'a\nb "q" c\\d'),
        ("count(text) > 0", "half a pair \ud800"),
    ],
)
def test_rules_read_text_of_any_language_as_it_is(tmp_path, condition, text):
    source = "package rules.a\nimport rego.v1\ntext := input.facts.text\n"
    source += f'emit contains {{"name": "derived.app.a", "rule": "r", "value": text}} if {condition}\n'
    (tmp_path / "a.rego").write_text(source)
    (emit,) = engine.RegoEngine(tmp_path, processes=1, verify=False).evaluate({"text": text}).emits
    assert emit["value"] == text.encode("utf-8", "replace").decode()


def test_changed_rules_without_version_bump_do_not_load(tmp_path):
    shutil.copytree(RULES, tmp_path / "rules")
    (tmp_path / "rules" / "order" / "rules" / "extra.rego").write_text("package rules.extra\n")
    with pytest.raises(EvaluationError, match="changed since the last build"):
        Processor(CATALOG, engine.RegoEngine(tmp_path / "rules"))


def test_core_imports_no_engine_workflow_or_web_library():
    forbidden = ("regopy", "temporalio", "fastapi", "rulesaga.adapters")
    for path in (SRC / "app").rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text())):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else []
            names += [node.module or ""] if isinstance(node, ast.ImportFrom) else []
            assert not [n for n in names if n.startswith(forbidden)], path
