import pytest
from order_payment.models import MODELS as CATALOG
from order_payment.shared.adapters.cli.main import connectors

from stateful_rules.adapters.connectors.rego.analyze import analyze, sources
from stateful_rules.app.graph.conflicts import check_conflicts, exclusive
from stateful_rules.app.graph.model import Condition, Rule
from stateful_rules.app.graph.standards import check_standards
from support import RULES

PATH = ("input", "order", "value", "amount_minor")


def rule(rule_id, *requires, gives="1"):
    return Rule(
        "rules.t", "emit", "emit", "derived.app.x", rule_id, keys=("item",), requires=list(requires), gives=gives
    )


def number(op, value):
    return Condition(PATH, op, ("number", value))


@pytest.mark.parametrize(
    ("one", "other", "expected"),
    [
        (number("lte", 5), number("gt", 5), True),
        (number("lte", 5), number("gte", 5), False),
        (number("lt", 5), number("eq", 5), True),
        (number("eq", 4), number("lt", 5), False),
        (number("eq", 5), number("neq", 5), True),
        (number("eq", 4), number("neq", 5), False),
        (number("eq", 4), number("eq", 5), True),
        (Condition(PATH, "absent"), Condition(PATH, "present"), True),
        (Condition(PATH[:2], "absent"), number("eq", 5), True),
        (Condition(PATH, "present"), Condition(("input", "other"), "present"), False),
    ],
)
def test_rules_exclude_each_other(one, other, expected):
    assert exclusive(rule("a", one), rule("b", other)) is expected
    assert exclusive(rule("b", other), rule("a", one)) is expected


def test_the_same_value_needs_no_exclusion():
    assert check_conflicts([rule("a"), rule("b")]) == []
    assert check_conflicts([rule("a"), rule("b", gives="2")])
    assert check_conflicts([rule("a", gives=None), rule("b", gives=None)])


def test_overlapping_rules_with_different_values_fail_lint(tmp_path):
    for path in RULES.rglob("*.rego"):
        target = tmp_path / path.relative_to(RULES)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(path.read_text())
    results = tmp_path / "payment" / "rules" / "results.rego"
    text = results.read_text()
    old = 'input.facts.task.payment.charge.value.items[id].status == "pending"'
    assert old in text
    results.write_text(text.replace(old, "input.facts.task.payment.charge.value.items[id]"))
    found = "\n".join(check_standards(analyze(tmp_path), sources(tmp_path), CATALOG, tmp_path, connectors()))
    first, second = "payment.report_pending_payment and ", "payment.report_paid_order may give derived.payment.result"
    assert first in found
    assert second in found


def test_every_is_forbidden(tmp_path):
    (tmp_path / "a.rego").write_text(
        "package rules.a\nimport rego.v1\nok(l) if { every v in l { v > 0 } }\n"
        'emit contains {"name": "derived.app.x", "rule": "a.b"} if ok(input.facts.input.app.a.value)\n'
    )
    assert "every" in [name for found in analyze(tmp_path) for name in found.builtins]
