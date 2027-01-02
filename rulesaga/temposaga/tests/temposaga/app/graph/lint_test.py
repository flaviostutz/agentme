import json
import shutil

import pytest
from order_payment.models import MODELS as CATALOG

from regosaga import analyze
from regosaga.app.graph.export import to_json
from support import RULES, SCENARIOS
from temposaga.adapters.cli.__main__ import main

CATALOG_ARG = ["--catalog", "order_payment.models:MODELS"]
LINKS = ["--connectors", "order_payment.shared.adapters.cli.main:connectors"]


def test_cli_lint_asks_for_a_build_and_writes_nothing(tmp_path, capsys):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    graph_folder = tmp_path / ".tmp" / "rules-graph" / "rules"
    lint_it = ["lint", *CATALOG_ARG, "--rules", str(rules), *LINKS]
    build_it = ["build", *CATALOG_ARG, "--rules", str(rules), *LINKS]

    assert main(build_it) == 0
    assert not graph_folder.exists()  # build writes only the manifest
    assert main(lint_it) == 0
    assert not graph_folder.exists()  # only `graph` writes the graph files

    payment = rules / "payment" / "rules" / "collection.rego"
    payment.write_text(payment.read_text() + "\n# changed\n")
    assert main(lint_it) == 1
    assert "out of date: run `temposaga build`" in capsys.readouterr().err


def test_cli_graph_writes_the_files_and_prints_where(tmp_path, capsys):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    graph_folder = tmp_path / ".tmp" / "rules-graph" / "rules"
    graph = ["graph", *CATALOG_ARG, "--rules", str(rules)]

    assert main(graph) == 0
    assert str(graph_folder) in capsys.readouterr().out
    (graph_folder / "rules-gone.mmd").write_text("flowchart LR\n")
    assert main(graph) == 0
    assert not (graph_folder / "rules-gone.mmd").exists()
    assert "payment.charge_cleared_order" in (graph_folder / "rules-payment.mmd").read_text()


def test_committed_manifest_is_current():
    assert main(["lint", *CATALOG_ARG, "--rules", str(RULES), *LINKS]) == 0


def test_example_scenarios_pass(capsys):
    assert main(["scenarios", *CATALOG_ARG, "--rules", str(RULES)]) == 0
    assert "6 scenario(s), 0 problem(s)" in capsys.readouterr().out


def test_wrong_and_missing_scenarios_are_reported(tmp_path, capsys):
    tests = tmp_path / "tests"
    shutil.copytree(SCENARIOS, tests)
    path = tests / "order" / "paid_and_delivered.json"
    path.write_text(path.read_text().replace("goal.order.completed", "goal.order.cancelled"))
    run = [*CATALOG_ARG, "--rules", str(RULES), "--tests", str(tests)]
    assert main(["scenarios", *run]) == 1
    assert "goal: expected goal.order.cancelled" in capsys.readouterr().err
    shutil.rmtree(tests / "payment")
    assert main(["scenarios", *run]) == 1
    assert "no scenario test for aggregate payment" in capsys.readouterr().err
    assert main(["lint", *CATALOG_ARG, "--rules", str(RULES), *LINKS]) == 0  # lint reads no scenario


def test_cli_simulate_shows_commands_and_facts(tmp_path, capsys):
    events = [
        {"kind": "input", "name": "input.order.details",
         "value": {"order_id": "o1", "amount_minor": 100, "status": "open"}},
        {"kind": "outcome", "task": "task.payment.charge", "item": "o1", "op": "reply", "status": "completed",
         "output": {"payment_id": "p1"}},
        {"at": 10},
    ]  # fmt: skip
    path = tmp_path / "events.json"
    path.write_text(json.dumps(events))
    assert main(["simulate", *CATALOG_ARG, "--rules", str(RULES), "--events", str(path)]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["steps"][0]["commands"][0].startswith("submit sim.e1.payment.charge.o1.1-")
    assert result["facts"]["reply"]["payment"]["charge"]["o1"] == {"payment_id": "p1"}
    with pytest.raises(ValueError, match="no instance"):
        main(["simulate", *CATALOG_ARG, "--rules", str(RULES), "--events", str(_bad(tmp_path))])


def _bad(tmp_path):
    path = tmp_path / "bad.json"
    path.write_text('[{"kind": "approve", "task": "task.payment.charge", "item": "x"}]')
    return path


def test_graph_shows_which_goals_unwind_a_task():
    edges = json.loads(to_json(analyze(RULES), CATALOG))["edges"]
    into_payment = {e["from"] for e in edges if e["to"] == "task.payment.charge" and e["rule"] == "unwinds"}
    assert into_payment == {"goal.order.cancelled", "goal.order.expired", "goal.order.rejected"}
