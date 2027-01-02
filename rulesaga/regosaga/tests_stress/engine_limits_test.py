"""The engine under stress: evaluations that run too long, crash or take too much memory."""

import pytest

from regosaga import EvaluationError, RegoEngine
from support import RULES, order, with_input


def test_runaway_and_crashed_evaluations_are_errors_and_the_engine_recovers():
    facts = with_input({}, "order.details", order())
    expected = RegoEngine(RULES, processes=1, verify=False).evaluate(facts)
    slow = RegoEngine(RULES, processes=1, timeout=0, verify=False)
    with pytest.raises(EvaluationError, match="needed more than"):
        slow.evaluate(facts)
    slow.timeout = 30
    assert slow.evaluate(facts) == expected
    child = slow._idle.queue[0]  # noqa: SLF001
    assert child is not None
    child.process.kill()
    assert slow.evaluate(facts) == expected


def test_rule_that_eats_memory_is_stopped(tmp_path):
    (tmp_path / "a.rego").write_text(
        "package rules.a\nimport rego.v1\n"
        'emit contains {"name": "derived.app.a", "rule": "r", "item": id, "value": row} if {\n'
        "\trow := input.app.rows.items[id]\n}\n"
    )
    facts = {"app": {"rows": {"items": {f"i{n}": {"text": "x" * 1000} for n in range(100_000)}}}}
    greedy = RegoEngine(tmp_path, processes=1, max_mb=40, timeout=60, verify=False)
    with pytest.raises(EvaluationError, match="needed more than 40 MB"):
        greedy.evaluate(facts)
    assert greedy.evaluate({}).emits == []  # the next one gets a new process
