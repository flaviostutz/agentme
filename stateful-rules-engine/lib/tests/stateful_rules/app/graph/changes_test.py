import json
import shutil

from order_payment.models import MODELS as CATALOG
from pydantic import BaseModel

from stateful_rules.adapters.cli.__main__ import main
from stateful_rules.app.facts.catalog import Catalog, FactType, TaskType
from stateful_rules.app.graph.changes import check_changes, check_migrations, records, stored_shapes
from support import RULES, SCENARIOS


class Order(BaseModel):
    amount: int


class OrderV2(BaseModel):
    amount: int
    title: str


def catalog(model, version=1, migrations=None):
    facts = [FactType("input.order", model)]
    return Catalog(facts, [TaskType("task.pay")], [], schema_version=version, migrations=migrations)


DOCS = {"a.b": {"logic": "1", "text": "1"}}
BEFORE = records(catalog(Order), DOCS)


def test_a_changed_model_needs_a_new_version_and_a_migration():
    found = check_changes(BEFORE, catalog(OrderV2), DOCS, [])
    expected = "the stored shape of input.order changed: raise schema_version to 2 and add a migration "
    assert found == [expected + "from schema 1 for input.order"]
    (error,) = check_changes(BEFORE, catalog(OrderV2, 2, {1: {}}), DOCS, [])
    assert "no migration from schema 1 handles it" in error
    assert check_changes(BEFORE, catalog(OrderV2, 2, {1: {"input.order": dict}}), DOCS, []) == []
    assert check_migrations(catalog(OrderV2, 3, {1: {}}))
    assert "went back" in check_changes(records(catalog(Order, 2), DOCS), catalog(Order), DOCS, [])[0]


def test_texts_do_not_change_a_shape():
    class Order(BaseModel):
        """Another text."""

        amount: int

    assert stored_shapes(catalog(Order)) == BEFORE["schema"]["shapes"]


def test_removed_rules_and_tasks_need_a_confirmation():
    empty = Catalog([FactType("input.order", Order)], [], [])
    found = "\n".join(check_changes(BEFORE, empty, {}, []))
    assert "a.b: rule removed or renamed" in found
    assert "task.pay: task type removed or renamed" in found
    assert "stored shape" not in found
    assert check_changes(BEFORE, empty, {}, ["a.b", "task.pay"]) == []


def test_lint_asks_before_forgetting_a_rule(tmp_path, capsys):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    manifest = rules / "manifest.json"
    known = json.loads(manifest.read_text())
    assert known["tasks"] == sorted(CATALOG.tasks)
    known["docs"]["payment.old_rule"] = {"logic": "1", "text": "1"}
    manifest.write_text(json.dumps(known))
    lint = ["lint", "--catalog", "order_payment.models:MODELS", "--rules", str(rules), "--tests", str(SCENARIOS)]
    lint += ["--connectors", "order_payment.adapters.cli.main:connectors", "--write"]
    assert main(lint) == 1
    assert "payment.old_rule: rule removed or renamed" in capsys.readouterr().err
    assert main([*lint, "--confirm", "payment.old_rule"]) == 0
    assert "payment.old_rule" not in manifest.read_text()
