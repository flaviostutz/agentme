import json
import shutil

import pytest
from order_payment.models import MODELS as CATALOG

from stateful_rules.adapters.cli.__main__ import main
from stateful_rules.adapters.connectors.rego.analyze import analyze
from stateful_rules.app.facts.catalog import Catalog, FactType, Goal, TaskType
from stateful_rules.app.graph.export import to_json
from stateful_rules.app.graph.lint import depends_on, lint
from stateful_rules.app.graph.model import Read, Rule
from support import RULES, SCENARIOS

CATALOG_ARG = ["--catalog", "order_payment.models:MODELS"]
TESTS_ARG = ["--tests", str(SCENARIOS)]
LINKS = ["--connectors", "order_payment.shared.adapters.cli.main:connectors"]


def rule(writes, *reads, kind="emit", rule_id=None, **extra):
    return Rule(
        "rules.t",
        kind,
        kind,
        writes,
        rule_id or writes,
        [Read(*r) if isinstance(r, tuple) else Read(r) for r in reads],
        **extra,
    )


def small_catalog(**payment):
    return Catalog(
        [FactType("input.app.a"), FactType("derived.app.x"), FactType("derived.app.y")],
        [
            TaskType("task.app.llm", effect="read_only", llm=True, gates=("derived.app.x",)),
            TaskType("task.app.pay", **payment),
        ],
        [Goal("goal.app.done")],
    )


def test_example_rules_pass():
    assert lint(analyze(RULES), CATALOG) == []


def test_task_rule_gating_on_own_reply_fails_lint():
    found = lint([rule("task.app.pay", "input.app.a", "reply.app.pay", kind="task")], small_catalog())
    assert any("its own reply" in error for error in found)


def test_dependencies_come_from_the_replies_a_task_rule_stands_on():
    ask = rule("task.app.llm", "input.app.a", kind="task")
    gate = rule("derived.app.x", "reply.app.llm")
    pay = rule("task.app.pay", "derived.app.x", kind="task")
    assert depends_on([ask, gate, pay], small_catalog()) == {"task.app.pay": ["task.app.llm"]}
    assert depends_on(analyze(RULES), CATALOG) == {"task.payment.charge": ["task.approval.review"]}


def test_ungated_llm_result_triggering_a_mutating_task_fails_lint():
    catalog = small_catalog()
    ask = rule("task.app.llm", "input.app.a", kind="task")
    ungated = rule("task.app.pay", "reply.app.llm", kind="task")
    assert any("without a gate" in error for error in lint([ask, ungated], catalog))
    gate = rule("derived.app.x", "reply.app.llm")
    gated = rule("task.app.pay", "derived.app.x", kind="task")
    assert lint([ask, gate, gated, rule("goal.app.done", "derived.app.x")], catalog) == []


def test_unguarded_negation_cycle_and_unreachable_goal_fail_lint():
    catalog = small_catalog()
    ask = rule("task.app.llm", "input.app.a", kind="task")
    negated = rule("derived.app.x", "input.app.a", ("reply.app.llm", True))
    assert any("negation" in error for error in lint([ask, negated, rule("goal.app.done", "derived.app.x")], catalog))
    cycle = [
        rule("derived.app.x", "derived.app.y"),
        rule("derived.app.y", "derived.app.x"),
        rule("goal.app.done", "derived.app.x"),
    ]
    found = lint(cycle, catalog)
    assert any("cycle" in error for error in found)
    assert any("unreachable goal: goal.app.done" in error for error in found)
    assert any("dead end" in error for error in found)


def test_rule_shape_errors():
    bad = [
        rule("input.app.a", "input.app.a"),
        rule("derived.app.z", "input.app.a"),
        rule(None, "input.app.a", rule_id="r1"),
        rule("derived.app.x", "input.app.a", rule_id="dup"),
        rule("derived.app.y", "input.app.a", rule_id="dup", builtins=["time.now_ns"], dynamic=True),
    ]
    found = "\n".join(lint(bad, small_catalog()))
    expected = ("may not write", "not in the catalog", "literal name", "duplicate rule id", "builtin", "literal paths")
    assert not [text for text in expected if text not in found]


def test_reads_through_helpers_and_negation_are_seen(tmp_path):
    (tmp_path / "a.rego").write_text(
        "package rules.a\nimport rego.v1\nimport data.lib.facts\n"
        'has_reply if facts.has(input.facts.reply.app.llm, "1")\n'
        'emit contains {"name": "derived.app.x", "rule": "r"} if {\n'
        "\tnot has_reply\n\ttime.now_ns() > 0\n\tinput.facts[_]\n}\n"
    )
    rules = analyze(tmp_path)
    emit = next(r for r in rules if r.kind == "emit")
    assert emit.calls == ["has_reply!"]
    assert emit.builtins == ["time.now_ns"]
    assert emit.dynamic


def test_cli_lint_bumps_version_and_graph_check_detects_stale(tmp_path, capsys):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    generated = rules / "_generated"
    shutil.rmtree(generated)
    lint_it = ["lint", *CATALOG_ARG, "--rules", str(rules), *TESTS_ARG, *LINKS]
    build_it = ["build", *CATALOG_ARG, "--rules", str(rules), *LINKS]
    assert main(lint_it) == 1
    assert "missing or out of date" in capsys.readouterr().err
    assert not generated.exists()  # lint writes nothing
    assert main(build_it) == 0
    assert main(lint_it) == 0

    payment = rules / "payment" / "rules" / "collection.rego"
    payment.write_text(payment.read_text() + "\n# changed\n")
    assert main(lint_it) == 1
    assert "out of date: run `stateful-rules build`" in capsys.readouterr().err
    assert main(build_it) == 0

    graph = ["graph", *CATALOG_ARG, "--rules", str(rules)]
    assert main([*graph, "--check"]) == 0
    (generated / "rules-gone.mmd").write_text("flowchart LR\n")
    (generated / "rules-payment.mmd").write_text("edited by hand\n")
    assert main([*graph, "--check"]) == 1
    assert main(graph) == 0
    assert main([*graph, "--check"]) == 0
    assert not (generated / "rules-gone.mmd").exists()
    assert "payment.charge_cleared_order" in (generated / "rules-payment.mmd").read_text()


def test_lint_notices_a_model_change_the_generated_files_miss(tmp_path, capsys):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    path = rules / "_generated" / "rules-all-graph.json"
    path.write_text(path.read_text().replace("Exact amount cleared", "An older description"))
    assert main(["lint", *CATALOG_ARG, "--rules", str(rules), *TESTS_ARG, *LINKS]) == 1
    assert "rules-all-graph.json" in capsys.readouterr().err


def test_rules_run_without_the_generated_folder(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules, ignore=shutil.ignore_patterns("_generated"))
    assert main(["scenarios", *CATALOG_ARG, "--rules", str(rules), *TESTS_ARG]) == 0


def test_committed_generated_files_are_current():
    assert main(["lint", *CATALOG_ARG, "--rules", str(RULES), *LINKS]) == 0


def test_example_scenarios_pass(capsys):
    assert main(["scenarios", *CATALOG_ARG, "--rules", str(RULES)]) == 0
    assert "6 scenario(s), 0 failed" in capsys.readouterr().out


def test_wrong_and_missing_scenarios_are_reported(tmp_path, capsys):
    tests = tmp_path / "tests"
    shutil.copytree(SCENARIOS, tests)
    path = tests / "order" / "paid_and_delivered.json"
    path.write_text(path.read_text().replace("goal.order.completed", "goal.order.cancelled"))
    run = [*CATALOG_ARG, "--rules", str(RULES), "--tests", str(tests)]
    assert main(["scenarios", *run]) == 1
    assert "goal: expected goal.order.cancelled" in capsys.readouterr().err
    shutil.rmtree(tests / "payment")
    assert main(["lint", *run, *LINKS]) == 1
    assert "no scenario test for aggregate payment" in capsys.readouterr().err


def test_cli_simulate_shows_commands_and_facts(tmp_path, capsys):
    events = [
        {"kind": "input", "name": "input.order.details",
         "value": {"order_id": "o1", "amount_minor": 100, "status": "open"}},
        {"kind": "outcome", "task": "task.payment.charge", "item": "o1", "op": "reply", "outcome": "applied",
         "data": {"payment_id": "p1"}},
        {"at": 10},
    ]  # fmt: skip
    path = tmp_path / "events.json"
    path.write_text(json.dumps(events))
    assert main(["simulate", *CATALOG_ARG, "--rules", str(RULES), "--events", str(path)]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["steps"][0]["commands"][0].startswith("request sim.e1.payment.charge.o1.1-")
    assert result["facts"]["reply"]["payment"]["charge"]["value"]["items"]["o1"] == {"payment_id": "p1"}
    with pytest.raises(ValueError, match="no instance"):
        main(["simulate", *CATALOG_ARG, "--rules", str(RULES), "--events", str(_bad(tmp_path))])


def _bad(tmp_path):
    path = tmp_path / "bad.json"
    path.write_text('[{"kind": "approve", "task": "task.payment.charge", "item": "x"}]')
    return path


def test_negating_a_reply_that_is_also_read_needs_no_other_reply():
    catalog = small_catalog()
    ask = rule("task.app.llm", "input.app.a", kind="task")
    gate = rule("derived.app.x", "reply.app.llm")
    pay = rule("task.app.pay", "derived.app.x", kind="task")
    done = rule("goal.app.done", "reply.app.pay", ("reply.app.pay", True))
    assert lint([ask, gate, pay, done], catalog) == []


def test_graph_shows_which_goals_unwind_a_task():
    edges = json.loads(to_json(analyze(RULES), CATALOG))["edges"]
    into_payment = {e["from"] for e in edges if e["to"] == "task.payment.charge" and e["rule"] == "unwinds"}
    assert into_payment == {"goal.order.cancelled", "goal.order.expired", "goal.order.rejected"}


def test_too_many_rules_in_one_package_fail_lint():
    names = [f"derived.app.d{n}" for n in range(26)]
    catalog = Catalog([FactType("input.app.a"), *map(FactType, names)], [], [])
    found = lint([rule(name, "input.app.a") for name in names], catalog)
    assert found == ["rules.t: 26 emit and task rules slow every evaluation; split it into packages of at most 25"]
    assert lint([rule(name, "input.app.a") for name in names[:25]], catalog) == []
