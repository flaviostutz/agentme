import json
import shutil

import pytest

from regosaga.adapters.cli.__main__ import main
from support import RULES, SCENARIOS, order, with_input

CATALOG = ["--catalog", "shop.catalog:MODELS"]


@pytest.fixture
def app(tmp_path):
    shutil.copytree(RULES, tmp_path / "shop", ignore=shutil.ignore_patterns("__pycache__", "manifest.json"))
    shutil.copytree(SCENARIOS, tmp_path / "tests" / "shop")
    return [*CATALOG, "--rules", str(tmp_path / "shop")], tmp_path


def test_lint_and_scenarios_pass_and_write_nothing(app):
    args, folder = app
    assert main(["lint", *args]) == 0
    assert main(["scenarios", *args]) == 0
    assert not (folder / "shop" / "manifest.json").exists()


def test_build_writes_the_manifest_that_lint_then_checks(app, capsys):
    args, folder = app
    assert main(["build", *args]) == 0
    assert main(["lint", *args]) == 0

    rego = folder / "shop" / "payment" / "rules" / "collection.rego"
    rego.write_text(rego.read_text() + "\n# changed\n")

    assert main(["lint", *args]) == 1
    assert "run `regosaga build`" in capsys.readouterr().err


def test_scenarios_report_rules_no_scenario_fires_and_aggregates_without_one(app, capsys):
    args, folder = app
    (folder / "tests" / "shop" / "order" / "unapproved_order_expired.json").unlink()
    assert main(["scenarios", *args]) == 1
    assert "order.expire_unapproved_order: fires in no scenario" in capsys.readouterr().err

    shutil.rmtree(folder / "tests" / "shop" / "payment")
    assert main(["scenarios", *args]) == 1
    assert "no scenario test for aggregate payment" in capsys.readouterr().err
    assert main(["lint", *args]) == 0  # lint looks at the rules and facts only


def test_scenarios_report_an_unexpected_outcome(app, capsys):
    args, folder = app
    path = folder / "tests" / "shop" / "order" / "cancelled.json"
    path.write_text(path.read_text().replace("goal.order.cancelled", "goal.order.completed"))
    assert main(["scenarios", *args]) == 1
    assert "goal: expected goal.order.completed" in capsys.readouterr().err


def test_graph_writes_the_files_and_prints_where(app, capsys):
    args, folder = app
    assert main(["graph", *args]) == 0
    printed = capsys.readouterr().out.strip()
    assert printed == str(folder / ".tmp" / "rules-graph" / "shop")
    assert "payment.charge_cleared_order" in (folder / ".tmp/rules-graph/shop/rules-payment.mmd").read_text()


def test_eval_prints_the_result(app, capsys):
    args, folder = app
    facts = folder / "facts.json"
    facts.write_text(json.dumps(with_input({}, "order.details", order())))

    assert main(["eval", *args, "--facts", str(facts), "--now", "7"]) == 0
    shown = json.loads(capsys.readouterr().out)
    assert shown["facts"]["timer"]["order"]["payment_deadline"]["o1"]["started_at"] == 7
    assert shown["sources"]["derived.approval.payment_clearance"] == {"rules": ["approval.clear_small_order"]}

    assert main(["eval", *args, "--facts", str(facts), "--now", "7", "--max-rounds", "1"]) == 1
    assert "did not converge" in capsys.readouterr().err
