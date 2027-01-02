from regosaga import Catalog, FactType, Goal, Rule, TaskContract, analyze
from regosaga.app.graph.lint import depends_on, lint
from regosaga.app.graph.model import Read
from support import CATALOG, RULES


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
            TaskContract("task.app.llm", effect="read_only", llm=True, gates=("derived.app.x",)),
            TaskContract("task.app.pay", **payment),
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
        'has_reply if input.reply.app.llm["1"]\n'
        'emit contains {"name": "derived.app.x", "rule": "r"} if {\n'
        "\tnot has_reply\n\ttime.now_ns() > 0\n\tinput[_]\n}\n"
    )
    rules = analyze(tmp_path)
    emit = next(r for r in rules if r.kind == "emit")
    assert emit.calls == ["has_reply!"]
    assert emit.builtins == ["time.now_ns"]
    assert emit.dynamic


def test_negating_a_reply_that_is_also_read_needs_no_other_reply():
    catalog = small_catalog()
    ask = rule("task.app.llm", "input.app.a", kind="task")
    gate = rule("derived.app.x", "reply.app.llm")
    pay = rule("task.app.pay", "derived.app.x", kind="task")
    done = rule("goal.app.done", "reply.app.pay", ("reply.app.pay", True))
    assert lint([ask, gate, pay, done], catalog) == []


def test_too_many_rules_in_one_package_fail_lint():
    names = [f"derived.app.d{n}" for n in range(26)]
    catalog = Catalog([FactType("input.app.a"), *map(FactType, names)], [], [])
    found = lint([rule(name, "input.app.a") for name in names], catalog)
    assert found == ["rules.t: 26 emit and task rules slow every evaluation; split it into packages of at most 25"]
    assert lint([rule(name, "input.app.a") for name in names[:25]], catalog) == []
